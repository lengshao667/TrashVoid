const path = require('node:path').win32

// Exact directory families and known roles outrank a generic extension. Never use a username or custom device label in public descriptions.
function storageFileContext(target, type = 'file') {
  const normalized = path.normalize(String(target || ''))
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
