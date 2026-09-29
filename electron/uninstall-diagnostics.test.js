const test = require('node:test')
const assert = require('node:assert/strict')
const { planError, diagnoseUnavailable } = require('./uninstall-diagnostics')
const { createApplicationUninstaller } = require('./application-uninstaller')
const record = { id: 'app', name: 'Example', location: 'D:\\Example', executablePath: 'D:\\Example\\app.exe', registryKey: 'HKCU\\Uninstall\\Example', uninstallAvailable: true, uninstallCommand: '"D:\\Example\\uninstall.exe"' }
const error = planError('UNINSTALLER_MISSING', '找不到本机卸载程序', 'D:\\Example\\uninstall.exe')
const missing = () => Object.assign(Error('missing'), { code: 'ENOENT' })
function stats(paths, denied = []) {
  return async target => {
    if (denied.includes(target)) throw Object.assign(Error('denied'), { code: 'EACCES' })
    if (!paths.includes(target)) throw missing()
    return { isDirectory: () => true, isSymbolicLink: () => false }
  }
}
test('uninstaller missing but app files remain gives repair guidance, not a deletion offer', async () => {
  const result = await diagnoseUnavailable(record, error, { lstat: stats([record.location]) })
  assert.match(result.message, /仍在/); assert.equal(result.openPath, record.location)
  assert.match(result.nextStep, /官方安装程序修复/)
})
test('missing folder on connected drive is distinguished from a disconnected drive', async () => {
  const stale = await diagnoseUnavailable(record, error, { lstat: stats(['D:\\']) })
  assert.equal(stale.message, '应用可能之前已删除或移动，只是名称还留在系统列表中。'); assert.equal(stale.nextStep, '')
  const offline = await diagnoseUnavailable(record, error, { lstat: stats([]) })
  assert.match(offline.message, /磁盘暂时无法访问/); assert.doesNotMatch(offline.message, /已删除/)
})
test('unreadable and unspecified locations are not declared already uninstalled', async () => {
  const denied = await diagnoseUnavailable(record, error, { lstat: stats(['D:\\'], [record.location]) })
  assert.match(denied.message, /暂时无法确认/)
  const unknown = await diagnoseUnavailable({ ...record, location: '', executablePath: '' }, error, { lstat: stats([]) })
  assert.match(unknown.message, /暂时无法确认/)
})
test('unavailable preview is cloneable and never creates an execution token; retry can recover', async () => {
  let exists = false, calls = 0
  const manager = createApplicationUninstaller({ listRegisteredApps: async () => [record], listWindowsAppxApps: async () => [], inspectExecutable: async () => null, planOptions: { exists: async () => exists }, diagnoseOptions: { lstat: stats(['D:\\']) }, launch: async () => { calls++ } })
  const preview = await manager.prepare(record, 4)
  assert.equal(preview.available, false); assert.equal(preview.token, undefined); assert.deepEqual(structuredClone(preview), preview)
  await assert.rejects(manager.execute(undefined, 4), /过期/); assert.equal(calls, 0)
  exists = true
  assert.ok((await manager.prepare(record, 4)).token)
})
