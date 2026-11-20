const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { localDrives, withDiskSpaceChange } = require('./cleanup-space-change')
const { openWindowsStorageSettings } = require('./windows-storage-settings')

test('Disk measurement only reads unique local drive roots, never UNC or arbitrary paths', () => {
  assert.deepEqual(localDrives(['d:\\Cache\\a', 'D:/Cache/b', 'C:\\Windows\\Temp\\x', '\\\\host\\share\\x', 'C:relative', 'https://example.com', null]), ['C:', 'D:'])
})

test('Cleanup measurements preserve unchanged, growing and shrinking available space without claiming logical bytes', async () => {
  const calls = [], samples = { 'C:': [100, 100], 'D:': [100, 75], 'E:': [50, 125] }
  const result = await withDiskSpaceChange(['C:\\x', 'D:\\x', 'E:\\x'], async () => {
    calls.push('operation')
    return { count: 3, bytes: 1000000 }
  }, async drive => { calls.push(drive); return { totalBytes: 1000, freeBytes: samples[drive].shift() } })
  assert.deepEqual(calls, ['C:', 'D:', 'E:', 'operation', 'C:', 'D:', 'E:'])
  assert.equal(result.count, 3); assert.equal(result.bytes, 1000000)
  assert.equal(result.diskSpaceChange.status, 'measured')
  assert.deepEqual(result.diskSpaceChange.drives.map(row => row.changeBytes), [0, -25, 75])
  assert.ok(Date.parse(result.diskSpaceChange.finishedAt) >= Date.parse(result.diskSpaceChange.startedAt))
})

test('Unreadable or replaced volumes never become a fabricated zero or a positive gain', async () => {
  let call = 0
  const result = await withDiskSpaceChange(['C:\\x', 'D:\\x', 'E:\\x'], async () => ({ status: 'partial', failed: 1 }), async drive => {
    if (drive === 'C:') throw Error('access denied')
    if (drive === 'D:') return { totalBytes: 1000, freeBytes: 50 }
    return { totalBytes: ++call === 1 ? 1000 : 2000, freeBytes: 100 }
  })
  assert.equal(result.status, 'partial'); assert.equal(result.failed, 1)
  assert.equal(result.diskSpaceChange.status, 'partial')
  assert.deepEqual(result.diskSpaceChange.drives.map(row => row.changeBytes), [null, 0, null])
})

test('Invalid statistics do not block a cleanup and failure never retries the operation', async () => {
  let operations = 0
  const result = await withDiskSpaceChange(['C:\\x'], async () => { operations++; return { count: 0 } }, async () => ({ totalBytes: 10, freeBytes: Infinity }))
  assert.equal(result.diskSpaceChange.status, 'unavailable'); assert.equal(operations, 1)
  await assert.rejects(withDiskSpaceChange(['C:\\x'], async () => { operations++; throw Error('cleanup failed') }, async () => ({ totalBytes: 10, freeBytes: 5 })), /cleanup failed/)
  assert.equal(operations, 2)
  assert.equal((await withDiskSpaceChange([], async () => ({}), () => assert.fail())).diskSpaceChange.status, 'not-applicable')
})

test('Windows cleanup bridge opens a fixed storage page only and reports launch failures', async () => {
  const calls = []
  assert.deepEqual(await openWindowsStorageSettings({ platform: 'win32', openExternal: async (...args) => calls.push(args), url: 'file:///C:/Windows/System32/cmd.exe' }), { opened: true })
  assert.deepEqual(calls, [['ms-settings:storagesense']])
  assert.deepEqual(await openWindowsStorageSettings({ platform: 'linux', openExternal: () => assert.fail() }), { opened: false })
  assert.deepEqual(await openWindowsStorageSettings({ platform: 'win32', openExternal: async () => { throw Error('blocked') } }), { opened: false })
})

test('Production cleanup handlers measure only their own verified manifest targets', () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8')
  assert.match(main, /withDiskSpaceChange\(manifest\.items\.map\(item => item\.payloadPath\)/)
  assert.match(main, /withDiskSpaceChange\(items\.map\(item => item\.root\)/)
  assert.match(main, /diskSpaceChange: result\.diskSpaceChange/)
  assert.match(main, /handle\('trashvoid:open-windows-storage-settings', \(\) => openWindowsStorageSettings/)
  assert.match(main, /handle\('trashvoid:open-storage-settings', \(\) => openWindowsStorageSettings/)
  const preload = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8')
  assert.match(preload, /openWindowsStorageSettings: \(\) => ipcRenderer\.invoke\('trashvoid:open-windows-storage-settings'\)/)
  assert.match(preload, /openStorageSettings: \(\) => ipcRenderer\.invoke\('trashvoid:open-storage-settings'\)/)
})
