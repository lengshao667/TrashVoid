const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const run = promisify(execFile)
const apps = new Map([
  ['notepad.exe', ['Microsoft.WindowsNotepad', '记事本', '查看和编辑文本']],
  ['mspaint.exe', ['Microsoft.Paint', '画图', '绘制和编辑图片']],
  ['mediaplayer.exe', ['Microsoft.ZuneMusic', '媒体播放器', '播放音频和视频']],
  ['gethelp.exe', ['Microsoft.GetHelp', '获取帮助', '获取 Windows 支持和故障排查帮助']],
  ['microsoftstore.exe', ['Microsoft.WindowsStore', '微软商店', '浏览和管理商店应用']],
  ['wt.exe', ['Microsoft.WindowsTerminal', 'Windows 终端', '打开命令行和 PowerShell 会话']]
])

function aliasIdentity(output) {
  if (!/0x8000001b\b/i.test(output)) return null
  const lines = [...output.matchAll(/^\s*[0-9a-f]+:\s+((?:[0-9a-f]{2} +){1,16})/gim)]
  const bytes = Buffer.from(lines.flatMap(line => line[1].trim().split(/\s+/).map(byte => parseInt(byte, 16))))
  if (bytes.length < 8 || bytes.length % 2 || bytes.readUInt32LE(0) !== 3) return null
  const [family, appId] = bytes.toString('utf16le', 4).split('\0')
  if (!family || !appId?.toLowerCase().startsWith(family.toLowerCase() + '!') || !/^[\w.-]+![\w.-]+$/.test(appId)) return null
  return { family, appId }
}

async function windowsAppAlias(target, { localAppData = process.env.LOCALAPPDATA, windowsRoot = process.env.SystemRoot, execute = run } = {}) {
  if (!localAppData || !windowsRoot) return null
  const root = path.win32.join(localAppData, 'Microsoft', 'WindowsApps')
  const entry = apps.get(path.win32.relative(root, target).toLowerCase())
  if (!entry) return null
  const [packageName, name, purpose] = entry
  const family = packageName + '_8wekyb3d8bbwe'
  const system = path.win32.join(windowsRoot, 'System32')
  const options = { windowsHide: true, timeout: 4000, maxBuffer: 32 * 1024 }
  try {
    const { stdout } = await execute(path.win32.join(system, 'fsutil.exe'), ['reparsepoint', 'query', target], options)
    const observed = aliasIdentity(stdout)
    if (observed?.family.toLowerCase() !== family.toLowerCase()) return null
    const script = "(Get-AppxPackage -Name '" + packageName + "' -ErrorAction Stop).PackageFamilyName"
    const installed = await execute(path.win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', script], options)
    if (!installed.stdout.split(/\r?\n/).some(line => line.trim().toLowerCase() === family.toLowerCase())) return null
    return { family, appId: observed.appId, name, purpose }
  } catch { return null }
}

module.exports = { windowsAppAlias, aliasIdentity }
