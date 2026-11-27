const test = require('node:test')
const assert = require('node:assert/strict')
const { createStartupManager, parseStartupApproved, extractExecutablePath, isProtectedStartupItem } = require('./startup-items')

test('parseStartupApproved interprets Windows Task Manager binary flags accurately', () => {
  assert.equal(parseStartupApproved([2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), true)
  assert.equal(parseStartupApproved([6, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), true)
  assert.equal(parseStartupApproved([3, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8]), false)
  assert.equal(parseStartupApproved([7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), false)
  assert.equal(parseStartupApproved(null), true)
})

test('extractExecutablePath handles quoted paths, bare exe paths, and fallbacks', () => {
  assert.equal(extractExecutablePath('"C:\\Program Files\\App\\app.exe" --minimized'), 'C:\\Program Files\\App\\app.exe')
  assert.equal(extractExecutablePath('C:\\Tools\\helper.exe /silent'), 'C:\\Tools\\helper.exe')
  assert.equal(extractExecutablePath('', 'C:\\Users\\Demo\\Startup\\demo.lnk'), 'C:\\Users\\Demo\\Startup\\demo.lnk')
})

test('startup manager protects system/security components and blocks unknown or machine toggles', async () => {
  const calls = []
  const manager = createStartupManager({
    platform: 'win32',
    runScript: async (_script, env) => {
      if (env && env.TV_STARTUP_NAME) {
        calls.push(env)
        return ''
      }
      return JSON.stringify([
        { scope: 'user', sourceKind: 'run', name: 'Steam', command: '"D:\\Steam\\steam.exe" -silent', approvedBytes: [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
        { scope: 'user', sourceKind: 'run', name: 'SecurityHealth', command: 'C:\\Windows\\System32\\SecurityHealthSystray.exe', approvedBytes: [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
        { scope: 'machine', sourceKind: 'run', name: 'VendorHelper', command: 'C:\\Program Files\\Vendor\\helper.exe', approvedBytes: [3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }
      ])
    }
  })

  const { items } = await manager.list()
  assert.equal(items.length, 3)
  const steam = items.find(i => i.name === 'Steam')
  const sec = items.find(i => i.name === 'SecurityHealth')
  const machine = items.find(i => i.name === 'VendorHelper')

  assert.equal(steam.enabled, true)
  assert.equal(steam.canToggle, true)
  assert.equal(sec.protected, true)
  assert.equal(sec.canToggle, false)
  assert.equal(machine.enabled, false)
  assert.equal(machine.canToggle, false)
  assert.equal(isProtectedStartupItem('SecurityHealth'), true)

  const disabled = await manager.toggle(steam.id, false)
  assert.equal(disabled.enabled, false)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].TV_STARTUP_NAME, 'Steam')
  assert.equal(calls[0].TV_STARTUP_ENABLED, '0')

  await assert.rejects(manager.toggle(sec.id, false), /保护/)
  await assert.rejects(manager.toggle(machine.id, true), /管理员权限/)
  await assert.rejects(manager.toggle('startup-nonexistent', false), /未找到/)
})
