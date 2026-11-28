const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { createFileOperationGate } = require('./file-operation-lock')
const { monitorDrive, plainPath } = require('./disk-monitor')
const exec = promisify(execFile)
const MINUTE = 60000
const MAX_WINDOW = 7 * 24 * 60 * MINUTE

async function windowsAppointment(drive, plan) {
  const task = 'TrashVoid-Monitor-' + monitorDrive(drive)[0]
  const literal = value => "'" + String(value).replaceAll("'", "''") + "'"
  const script = !plan
    ? `if (Get-ScheduledTask -TaskName ${literal(task)} -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName ${literal(task)} -Confirm:$false }`
    : `$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$a = New-ScheduledTaskAction -Execute ${literal(process.execPath)} -Argument ${literal('--scheduled-monitor ' + drive)}
$start = [DateTimeOffset]::FromUnixTimeMilliseconds(${plan.start}).LocalDateTime
$end = [DateTimeOffset]::FromUnixTimeMilliseconds(${plan.end}).LocalDateTime
$t = @((New-ScheduledTaskTrigger -Once -At $start), (New-ScheduledTaskTrigger -Once -At $end), (New-ScheduledTaskTrigger -AtLogOn -User $user))
$p = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$s = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances Queue -ExecutionTimeLimit (New-TimeSpan -Minutes 25)
Register-ScheduledTask -TaskName ${literal(task)} -Action $a -Trigger $t -Principal $p -Settings $s -Force | Out-Null`
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const executable = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  try {
    await exec(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from("$ErrorActionPreference = 'Stop'\n" + script, 'utf16le').toString('base64')], {
      windowsHide: true,
      timeout: 20000,
      env: { ...process.env, PSModulePath: path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules') }
    })
  } catch { throw Error('Windows 计划任务操作失败，请检查任务计划程序后重试。') }
}

function createMonitorComparisons({ directory, monitor, resolveRoot, register = windowsAppointment, canSchedule, now = Date.now,
  gateFor = filename => createFileOperationGate({ directory, filename }) }) {
  const gates = new Map()
  const location = drive => path.join(directory(), 'disk-monitor-' + monitorDrive(drive)[0] + '-comparisons.json')
  function gate(drive, type) {
    const key = monitorDrive(drive)[0].toLowerCase() + '-' + type
    if (!gates.has(key)) gates.set(key, gateFor('disk-monitor-' + key + '.lock'))
    return gates.get(key)
  }
  async function read(drive) {
    const filename = location(drive)
    await plainPath(filename)
    try {
      const value = JSON.parse(await fs.readFile(filename, 'utf8'))
      if (value.version !== 1) throw Error('对比记录版本无效。')
      return value
    } catch (e) { if (e.code === 'ENOENT') return { version: 1 }; throw e }
  }
  async function update(drive, next) {
    const filename = location(drive)
    const temp = filename + '.' + randomUUID() + '.new'
    try {
      await fs.writeFile(temp, JSON.stringify(next), { flag: 'wx', mode: 0o600 })
      await fs.rename(temp, filename)
    } finally { await fs.unlink(temp).catch(() => {}) }
  }
  async function report(input) {
    const state = await read(input.drive)
    const plan = state[input.mode]
    if (!plan?.id || ['registering', 'cancelled', 'missed'].includes(plan.status)) return { plan, ...(await monitor().settings(input.drive)), recorded: false, groups: [] }
    const result = await monitor().report({ ...input, scopeRoot: plan.root, comparisonId: plan.id, period: 0 })
    // A committed snapshot may precede the plan update by a few milliseconds.
    return { ...result, plan }
  }
  async function details(input) {
    const plan = (await read(input.drive))[input.mode]
    if (plan?.status !== 'done') return { items: [], total: 0 }
    return monitor().details({ ...input, scopeRoot: plan.root, comparisonId: plan.id, period: 0 })
  }
  async function manual(drive, root) {
    return gate(drive, 'manual').run(async () => {
      const plan = await gate(drive, 'state').run(async () => {
        const state = await read(drive)
        if (state.manual && state.manual.status !== 'done') return state.manual
        const next = { id: randomUUID(), root: await resolveRoot(root, drive), status: 'pending' }
        await update(drive, { ...state, manual: next })
        return next
      })
      return capture(drive, 'manual', plan)
    })
  }
  async function capture(drive, mode, plan) {
    const before = await monitor().report({ drive, scopeRoot: plan.root, comparisonId: plan.id, period: 0 })
    if ((before.history?.length || 0) > 1 || (mode === 'auto' && plan.status === 'pending' && before.recorded)) {
      return sync(drive, mode, plan, before)
    }
    let watcher
    if (mode === 'auto') {
      watcher = setInterval(async () => {
        const active = await read(drive).catch(() => null)
        if (active && (active.auto?.id !== plan.id || active.auto?.status === 'cancelled')) monitor().cancel(drive, plan.id)
      }, 1000)
    }
    let result
    try { result = await monitor().check(drive, plan.root, plan.id) }
    finally { clearInterval(watcher) }
    if (result.phase === 'waiting' || result.phase === 'error') {
      if (mode === 'auto') await gate(drive, 'state').run(async () => {
        const state = await read(drive)
        if (state.auto?.id === plan.id && state.auto.status !== 'cancelled') {
          await update(drive, { ...state, auto: { ...plan, message: result.message || '本次检查未完成。' } })
        }
      })
      return result
    }
    const after = await monitor().report({ drive, scopeRoot: plan.root, comparisonId: plan.id, period: 0 })
    if (!after.recorded) return result
    await sync(drive, mode, plan, after)
    return result
  }
  function sync(drive, mode, plan, report) {
    return gate(drive, 'state').run(async () => {
      const state = await read(drive)
      if (state[mode]?.id !== plan.id || state[mode].status === 'cancelled') return
      const done = (report.history?.length || 0) >= 2
      await update(drive, { ...state, [mode]: { ...plan, message: undefined, status: done ? 'done' : 'started' } })
      if (mode === 'auto' && done) await register(drive, null).catch(() => {})
      return { phase: 'idle' }
    })
  }
  async function book(input) {
    const drive = monitorDrive(input.drive)
    if (!canSchedule()) throw Error('预约检查需要在已安装的 TrashVoid 中使用。')
    const current = now(), immediate = input.start == null
    const start = immediate ? current : input.start, end = input.end
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < current - MINUTE || end - start < 5 * MINUTE || end > current + MAX_WINDOW) {
      throw Error('请选择未来 7 天内的时间，两次检查至少间隔 5 分钟。')
    }
    const root = await resolveRoot(input.root, drive)
    const plan = { id: randomUUID(), root, start, end, status: 'pending' }
    await gate(drive, 'state').run(async () => {
      const state = await read(drive)
      if (['pending', 'started', 'registering'].includes(state.auto?.status)) throw Error('已有预约，请先取消。')
      await update(drive, { ...state, auto: { ...plan, status: 'registering' } })
      try {
        await register(drive, { ...plan, start: immediate ? start + MINUTE : start })
        await update(drive, { ...state, auto: plan })
      } catch (e) {
        await update(drive, state)
        throw e
      }
    })
    if (immediate) await runScheduled(drive)
    return (await read(drive)).auto
  }
  async function cancel(drive) {
    return gate(drive, 'state').run(async () => {
      const state = await read(drive)
      if (!['pending', 'started', 'registering'].includes(state.auto?.status)) return
      await update(drive, { ...state, auto: { ...state.auto, status: 'cancelled' } })
      await register(drive, null)
    })
  }
  async function runScheduled(drive) {
    return gate(drive, 'auto').run(async () => {
      let plan = (await read(drive)).auto
      if (['done', 'missed', 'cancelled'].includes(plan?.status)) {
        await gate(drive, 'state').run(async () => {
          if ((await read(drive)).auto?.id === plan.id) await register(drive, null)
        })
        return
      }
      if (!plan || !['pending', 'started'].includes(plan.status) || now() < plan.start) return
      if (plan.status === 'pending' && now() >= plan.end) {
        // A recovered start must precede the intended end to make a real comparison.
        await gate(drive, 'state').run(async () => {
          const state = await read(drive)
          if (state.auto?.id === plan.id && state.auto.status === 'pending') {
            const saved = await monitor().report({ drive, scopeRoot: plan.root, comparisonId: plan.id, period: 0 })
            plan = { ...plan, status: saved.recorded ? 'started' : 'missed' }
            await update(drive, { ...state, auto: plan })
            if (plan.status === 'missed') await register(drive, null).catch(() => {})
          }
        })
        if (plan.status !== 'started') return
      }
      if (plan.status === 'started' && now() < plan.end) return
      return capture(drive, 'auto', plan)
    })
  }
  return { report, details, manual, book, cancel, runScheduled }
}
module.exports = { createMonitorComparisons }
