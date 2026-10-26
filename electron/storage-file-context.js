const path = require('node:path').win32
const { cacheFileLayoutAllows, STEAM_CACHE_LAYOUTS } = require('./cache-file-layout')

// Exact directory families and known roles outrank a generic extension. Never use a username or custom device label in public descriptions.
function storageFileContext(target, type = 'file') {
  const normalized = path.normalize(String(target || ''))
  if (type !== 'folder') for (const [layout, cache] of Object.entries(STEAM_CACHE_LAYOUTS)) {
    const configuredRoot = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, cache.relativeRoot) : ''
    const standardRoot = normalized.match(/^[a-z]:\\users\\[^\\]+\\appdata\\local\\/i)?.[0]
    const root = configuredRoot && normalized.toLowerCase().startsWith(configuredRoot.toLowerCase() + '\\')
      ? configuredRoot : standardRoot ? path.join(standardRoot, cache.relativeRoot) : ''
    if (root && normalized.toLowerCase().startsWith(root.toLowerCase() + '\\') && cacheFileLayoutAllows(layout, normalized.slice(root.length + 1))) return { role: {
      kind: cache.kind, owner: 'Steam', ownerSpecific: true, confidence: 0.97, completeDescription: true,
      contextEvidence: 'Steam 精确网页缓存子目录与已核对的 Chromium 缓存文件名同时匹配',
      what: layout === 'steam-code-cache' ? 'Steam 网页界面保存的脚本编译缓存，用来加快页面运行。' : layout === 'steam-gpu-cache' ? 'Steam 网页界面保存的图形缓存，用来加快页面显示。' : 'Steam 商店和库等网页界面保存的资源缓存，用来减少重复加载。',
      result: '不再需要这些缓存时，关闭 Steam 和相关网页进程后可以确认清理。之后页面可能重新加载或编译，不处理账号信息、游戏和存档。'
    } }
  }
  const windowsRoot = process.env.WINDIR || process.env.SystemRoot
  const configuredDismLog = windowsRoot && normalized.toLowerCase() === path.join(windowsRoot, 'Logs', 'DISM', 'dism.log.bak').toLowerCase()
  if (type !== 'folder' && (configuredDismLog || /^[a-z]:\\windows\\logs\\dism\\dism\.log\.bak$/i.test(normalized))) return { role: {
    kind: 'log-file', owner: 'Windows', ownerSpecific: true, confidence: 0.97, cleanupRoute: 'daily', completeDescription: true,
    contextEvidence: 'Windows DISM 日志位置与固定历史日志文件名同时匹配',
    what: '系统修复工具 DISM 保存的上一份历史日志，不是系统文件的备份。',
    result: '不再排查对应的旧故障时，可以在日常清理中确认清理。当前日志和正在修复系统时的记录会保留，删除后会失去这份历史记录。'
  } }
  const configuredPipRoot = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'pip', 'Cache', 'http-v2') : ''
  const pipRelative = configuredPipRoot && normalized.toLowerCase().startsWith(configuredPipRoot.toLowerCase() + '\\')
    ? normalized.slice(configuredPipRoot.length + 1)
    : normalized.match(/^[a-z]:\\users\\[^\\]+\\appdata\\local\\pip\\cache\\http-v2\\(.+)$/i)?.[1]
  if (type !== 'folder' && pipRelative && cacheFileLayoutAllows('pip-http-v2', pipRelative)) return { role: {
    kind: 'application-cache', owner: 'pip', ownerSpecific: true, confidence: 0.97, completeDescription: true,
    contextEvidence: 'pip 默认 HTTP 缓存位置、五级散列目录和 56 位缓存文件名相互匹配',
    what: 'pip 安装 Python 软件包时保存的下载缓存，用来避免重复下载，不是已经安装的软件包。',
    result: '没有安装任务且不需要保留离线下载副本时可以清理。不会卸载已经安装的软件包，但之后安装时可能需要联网重新下载。'
  } }
  const standardAvd = normalized.match(/(?:^|\\)\.android\\(?:avd\\)?([^\\]+)\.avd(?:\\(.*))?$/i)
  const avd = standardAvd || normalized.match(/(?:^|\\)([^\\]+)\.avd(?:\\(.*))?$/i)
  if (avd) {
    const root = normalized.slice(0, normalized.length - (avd[2] ? avd[2].length + 1 : 0))
    const publicDevice = avd[1].match(/^pixel[_ -](\d{1,2}[a-z]?)(?:[_ -](pro|xl|fold))?$/i)
    const device = publicDevice ? 'Pixel ' + publicDevice[1] + (publicDevice[2] ? ' ' + publicDevice[2] : '') : '这台'
    const prefix = (standardAvd ? '' : '疑似') + (publicDevice ? device + ' 安卓模拟器' : '这台安卓模拟器')
    const relative = String(avd[2] || '').toLowerCase()
    const role = { owner: 'Android Emulator', kind: 'development-data', preserve: true,
      completeDescription: true, confidence: standardAvd ? 0.96 : 0.75, contextFormatKinds: ['disk-image', 'virtual-disk'],
      contextEvidence: '安卓虚拟设备目录结构与固定工作文件名相互匹配' }
    if (type === 'folder') {
      if (relative) return null
      return { avdRoot: root, role: { ...role, what: prefix + '的设备文件夹，保存这台模拟手机的配置和本地数据。',
        result: '不是 Windows 系统目录或普通缓存。仍使用这个模拟器时保留；不再使用时先备份数据，再通过 Android Studio 设备管理器删除对应虚拟设备。' } }
    }
    if (/^sdcard\.img(?:\.qcow2)?$/.test(relative)) return { avdRoot: root, role: { ...role,
      what: prefix + '的虚拟存储卡文件，以一个文件模拟手机存储卡，可保存下载、图片等资料。',
      result: '不是 Windows 系统文件，也不是普通缓存。删除会丢失这张虚拟卡的数据；仍使用时保留，不再使用时先备份，再通过 Android Studio 设备管理器管理对应设备。' } }
    if (/^userdata(?:-qemu)?\.img(?:\.qcow2)?$/.test(relative)) return { avdRoot: root, role: { ...role,
      what: prefix + '的数据盘，保存模拟手机安装的应用、设置和本地资料' + (relative.endsWith('.qcow2') ? '；这个文件记录数据盘的修改。' : '。'),
      result: '删除可能丢失这台模拟手机的应用数据、设置和资料，或影响它恢复原来的状态。建议保留；不再使用时先备份，再通过 Android Studio 设备管理器删除对应虚拟设备。' } }
    if (/^(?:system|vendor|ramdisk|cache)\.img(?:\.qcow2)?$/.test(relative) || /^snapshots\\/.test(relative)) return { avdRoot: root, role: { ...role,
      what: prefix + (relative.startsWith('snapshots\\') ? '保存的运行状态，用来恢复上次运行，可能关联应用及本地数据。' : '的工作磁盘文件，用于它的系统运行或临时工作数据，不是电脑的 Windows 系统文件。'),
      result: '请通过模拟器或 Android Studio 设备管理器管理，不要仅凭文件名或大小单独删除，以免影响模拟器或丢失需要的数据。' } }
  }
  const install = normalized.match(/\\\.cache\\codex-runtimes\\codex-runtime-install-[^\\]+\\([^\\]+)$/i)
  if (install && type !== 'folder' && /^node-runtime\.tar\.gz$/i.test(install[1])) return { runtimeArchive: true, role: {
    owner: 'Codex', kind: 'archive', preserve: true, confidence: 0.93, completeDescription: true,
    contextFormatKinds: ['archive'], contextEvidence: 'Codex 运行环境安装目录与固定下载包名称同时匹配',
    what: 'Codex 准备工具运行环境时下载的安装压缩包，用来安装运行代码等工具所需的配套文件。',
    result: '可能仍在下载、解压或安装中；先确认安装已完成且 Codex 正常运行，再考虑清理这个下载包。不要把已经解压的运行环境目录当作缓存一起删除。'
  } }
  if (/\\\.cache\\codex-runtimes\\codex-[a-z0-9-]+-runtime(?:\\|$)/i.test(normalized)) return { role: {
    owner: 'Codex', kind: 'development-dependency', preserve: true, confidence: 0.95, completeDescription: true,
    contextEvidence: '匹配 Codex 已解压工具运行环境目录，而非下载暂存目录',
    what: 'Codex 已解压的工具运行环境，用来运行代码、文档等配套工具；目录名有 cache 也不代表可以随意清理。',
    result: '删除可能使相关工具无法运行或需要重新下载环境，建议保留；移除环境应通过所属软件管理。'
  } }
  return null
}

module.exports = { storageFileContext }
