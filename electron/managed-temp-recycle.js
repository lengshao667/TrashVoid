const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const KIND = 'TV-managed-temp-workspace-v1'
const locator = directory => path.join(directory, 'managed-temp-workspace.json')
const key = value => path.resolve(value).toLowerCase()
const inside = (file, root) => key(file) === key(root) || key(file).startsWith(key(root) + path.sep)

async function registerManagedWorkspace(workspace, roamingDirectory) {
  if (process.platform !== 'win32' || !path.isAbsolute(roamingDirectory || '')) return
  const { writeState } = require('../scripts/delivery-state.cjs')
  await writeState(locator(path.join(roamingDirectory, 'trashvoid-app')), { kind: KIND, workspace: path.resolve(workspace) }, KIND)
}

async function readManagedWorkspace(directory) {
  try {
    const { plainPath } = require('../scripts/delivery-state.cjs')
    const filename = locator(directory)
    await plainPath(filename)
    const stat = await fs.lstat(filename)
    if (!stat.isFile() || stat.size > 8192) return null
    const value = JSON.parse(await fs.readFile(filename, 'utf8'))
    if (value.kind !== KIND || !path.isAbsolute(value.workspace || '')) return null
    return path.resolve(value.workspace)
  } catch { return null }
}

function selectedArtifact(record, selected, exclusions, tempRoot) {
  if (key(record.parent) !== key(tempRoot) || !Array.isArray(record.entries) ||
      exclusions.some(item => typeof item.path === 'string' && (inside(item.path, record.output) || inside(record.output, item.path)))) return false
  const children = record.entries.filter(item => !item.directory)
  return children.length > 0 && children.every(item => {
    if (typeof item.path !== 'string' || !item.path) return false
    const file = path.resolve(record.output, item.path)
    return key(file) !== key(record.output) && inside(file, record.output) && selected.has(key(file))
  })
}

async function recycleFromPackage(record) {
  const script = await fs.readFile(path.join(__dirname, '../scripts/recycle-temp-artifact.ps1'))
  const nativeSource = await fs.readFile(path.join(__dirname, 'batch-recycle.cs'))
  const decodeLine = '[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))'
  const source = "Add-Type -TypeDefinition (" + decodeLine + ") -ErrorAction Stop\n" +
    "& ([ScriptBlock]::Create(" + decodeLine + ")) -Record $env:TV_MANAGED_TEMP_RECORD -NoPrompt"
  const powershell = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
  await new Promise((resolve, reject) => {
    const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Sta', '-EncodedCommand', Buffer.from(source, 'utf16le').toString('base64')], {
      windowsHide: true, timeout: 120000, stdio: ['pipe', 'ignore', 'ignore'],
      env: { ...process.env, PSModulePath: path.join(path.dirname(powershell), 'Modules'), TV_MANAGED_TEMP_RECORD: record }
    })
    child.on('error', reject)
    child.on('close', code => code === 0 ? resolve() : reject(Error('旧验收目录没有通过无提示回收检查。')))
    child.stdin.on('error', reject)
    child.stdin.end(nativeSource.toString('base64') + '\n' + script.toString('base64') + '\n')
  })
}

async function recycleSelectedArtifacts({ workspace, targets, listExclusions, shouldContinue, assertHeld }) {
  // Preselect through the reviewed index. Directory names alone grant no permissions.
  const tempRoot = path.resolve(os.tmpdir())
  const selected = new Set(targets.filter(item => inside(item.path, tempRoot)).map(item => key(item.path)))
  if (!selected.size || !shouldContinue()) return []
  const { withDeliveryLock } = require('../scripts/delivery-state.cjs')
  const { retireArtifacts } = require('../scripts/temp-artifacts.cjs')
  const moved = []
  try {
    await withDeliveryLock(workspace, lease => retireArtifacts(workspace, {
      assertHeld: () => { lease.assertHeld(); assertHeld() },
      select: async record => shouldContinue() && selectedArtifact(record, selected, await listExclusions(), tempRoot),
      recycle: recycleFromPackage,
      onRecycled: record => {
        const files = record.entries.filter(item => !item.directory)
        moved.push({ path: record.output, count: files.length, bytes: files.reduce((sum, item) => sum + item.bytes, 0) })
      }
    }))
  } catch {
    // No usable ledger or busy delivery. Individual files still have their
    // existing snapshot checks; preserve any directories already reported moved.
  }
  return moved
}

module.exports = { registerManagedWorkspace, readManagedWorkspace, selectedArtifact, recycleSelectedArtifacts }
