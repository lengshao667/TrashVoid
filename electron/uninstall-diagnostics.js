const fs = require('node:fs/promises')
const path = require('node:path').win32

function planError(code, message, target = '') { return Object.assign(new Error(message), { code, target }) }
async function diagnoseUnavailable(record, error, { lstat = fs.lstat } = {}) {
  const diagnostic = { code: error.code || 'unsupported', title: '暂时无法使用这个卸载入口', message: error.message, evidence: [], nextStep: '请使用该应用官方安装程序修复卸载入口，然后在这里重新检查。', openPath: '' }
  if (error.code !== 'UNINSTALLER_MISSING') return diagnostic
  diagnostic.title = '未找到卸载程序'
  diagnostic.nextStep = ''
  const location = record.location || '', executable = record.executablePath || ''
  const targets = [...new Set([location, executable].filter(value => /^[a-z]:\\/i.test(value)))]
  const states = await Promise.all(targets.map(async target => {
    try { const stat = await lstat(target); return { target, state: stat.isSymbolicLink() ? 'link' : 'exists' } }
    catch (e) { return { target, state: e.code === 'ENOENT' ? 'missing' : 'unreadable' } }
  }))
  diagnostic.evidence = error.target ? ['登记的卸载程序：' + error.target] : []
  const existing = states.find(item => item.state === 'exists')
  if (existing) {
    diagnostic.message = '应用文件夹仍在，但找不到卸载程序，暂时无法卸载。'
    diagnostic.nextStep = '如果应用还能打开，可用官方安装程序修复后再卸载。'
    diagnostic.openPath = existing.target
  } else if (states.length && states.every(item => item.state === 'missing')) {
    const driveRoots = [...new Set(targets.map(target => path.parse(target).root))]
    const mounted = await Promise.all(driveRoots.map(async target => { try { return (await lstat(target)).isDirectory() } catch { return false } }))
    if (mounted.every(Boolean)) {
      diagnostic.message = '应用可能之前已删除或移动，只是名称还留在系统列表中。'
      diagnostic.evidence.push('原安装位置：' + location)
    } else {
      diagnostic.message = '原安装磁盘暂时无法访问，连接或解锁磁盘后再试。'
    }
  } else {
    diagnostic.message = '找不到卸载程序，暂时无法确认应用是否已删除或移动。'
  }
  return diagnostic
}
module.exports = { planError, diagnoseUnavailable }
