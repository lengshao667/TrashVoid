const path = require('node:path')
const { describeSoftwarePurpose } = require('./software-purpose')
const { formats } = require('./file-knowledge')
const { annotateExplanation } = require('./recognition-policy')

const winPath = path.win32
const knownFileExtensions = new Set(formats.flatMap(([, , extensions]) => extensions.split(' ').map(extension => '.' + extension)))
const REGENERABLE_CACHE_EXTENSIONS = new Set([
  '', '.tmp', '.temp', '.cache', '.log', '.dmp', '.etl', '.pid',
  '.lck', '.lock', '.idx', '.bin', '.db'
])
// Program-class extensions whose identity is fixed by the executable/PE format.
// A product name that merely contains "crash"/"dump" must not override them
// (for example "Adobe Crash Processor.exe", a real PE executable). Note that
// .exe/.com/.scr/.ocx/.cpl are not represented in `knownFileExtensions`, so this
// explicit set is the authoritative guard for the name-based crash-dump guess.
const PROGRAM_CLASS_EXTENSIONS = new Set(['.exe', '.dll', '.sys', '.msi', '.com', '.scr', '.ocx', '.cpl'])
const PERSONAL_OR_SECRET_EXTENSIONS = new Set([
  '.1pif', '.1pux', '.aep', '.agilekeychain', '.blend', '.cer', '.csproj', '.dbx',
  '.doc', '.docx', '.dwg', '.kdb', '.key', '.keychain', '.keychain-db', '.mdb',
  '.msf', '.olk', '.olm', '.opvault', '.ovpn', '.pdf', '.pem', '.pfx', '.ppk',
  '.ppt', '.pptx', '.prproj', '.psafe3', '.psd', '.sav', '.save', '.sln', '.tblk',
  '.uproject', '.vcxproj', '.vdi', '.vmdk', '.wallet', '.wps', '.xls', '.xlsx'
])

function explainAuditedCachePath(lowerPath, extension, extensionEvidence) {
  if (PERSONAL_OR_SECRET_EXTENSIONS.has(extension)) return null
  const audited = (fields) => createExplanation({ source: 'audited-cache-rule', ...fields })
  if (/\\netease\\cloudmusic\\update\\/.test(lowerPath)) {
    return audited({ kind: 'update-package', what: '网易云音乐客户端下载的更新安装包缓存。',
      result: '不影响已安装的客户端和已下载歌曲，下次更新时会重新下载。', confidence: 0.96,
      evidence: ['位于网易云音乐 update 更新缓存目录', extensionEvidence] })
  }
  if (/\\netease\\cloudmusic\\cache\\cache\\/.test(lowerPath)) {
    return audited({ kind: 'application-cache', what: '网易云音乐在线听歌保存的临时音频缓存。',
      result: '不影响已下载歌曲与账号，下次听歌会重新联网缓冲。', confidence: 0.96,
      evidence: ['位于网易云音乐 Cache\\Cache 音频缓存目录', extensionEvidence] })
  }
  if (/\\baidu\\baidunetdisk\\autoupdate\\download\\/.test(lowerPath)) {
    return audited({ kind: 'update-package', what: '百度网盘自动更新下载的安装包缓存。',
      result: '不影响网盘文件和客户端运行，下次检查更新时会按需重新下载。', confidence: 0.96,
      evidence: ['位于百度网盘 AutoUpdate\\Download 目录', extensionEvidence] })
  }
  if (/\\(microsoft\\edge|google\\chrome)\\user data\\component_crx_cache\\/.test(lowerPath)) {
    return audited({ kind: 'update-package', what: '浏览器内置组件更新留下的扩展包缓存。',
      result: '不影响收藏夹、密码和已安装扩展，浏览器会按需重新获取。', confidence: 0.96,
      evidence: ['位于浏览器 component_crx_cache 目录', extensionEvidence] })
  }
  if (/\\(microsoft\\edge|google\\chrome)\\user data\\(grshadercache|graphitedawncache)\\/.test(lowerPath)) {
    return audited({ kind: 'shader-cache', what: '浏览器保存的图形着色器渲染缓存。',
      result: '删除后浏览器会按需重新生成，首次渲染部分页面可能稍慢。', confidence: 0.97,
      evidence: ['位于浏览器着色器缓存目录', extensionEvidence] })
  }
  if (/\\microsoft\\windows\\inetcache\\/.test(lowerPath)) {
    return audited({ kind: 'browser-cache', what: 'Windows 系统网络组件（WinINET）保存的临时网页缓存。',
      result: '删除后系统与相关应用会按需重新下载，不影响文档与账号。', confidence: 0.95,
      evidence: ['位于 Windows INetCache 目录', extensionEvidence] })
  }
  if (/\\deliveryoptimization\\cache\\/.test(lowerPath)) {
    return audited({ kind: 'windows-update-cache', what: 'Windows 传递优化保存的系统更新分发缓存。',
      result: '删除后系统需要更新时会重新下载，不影响已安装的更新。', confidence: 0.97,
      evidence: ['位于 Windows DeliveryOptimization\\Cache 目录', extensionEvidence] })
  }
  if (/\\douyin\\(cache|code cache|gpucache|ttnetcache\\disk_cache)\\/.test(lowerPath)) {
    return audited({ kind: 'application-cache', what: '抖音电脑版保存的页面、脚本或媒体网络缓存。',
      result: '不影响账号、收藏和发布内容，下次打开时会重新加载。', confidence: 0.96,
      evidence: ['位于抖音客户端专用缓存目录', extensionEvidence] })
  }
  if (/\\jianyingpro\\user data\\cache\\(effect|dynamicdownloader|prerender|image)\\/.test(lowerPath)) {
    return audited({ kind: 'application-cache', what: '剪映专业版下载的特效、缩略图或预览渲染缓存。',
      result: '不会删除本地剪辑草稿和导出视频，使用对应素材或预览时会按需重新生成。', confidence: 0.95,
      evidence: ['位于剪映专业版素材与渲染缓存子目录', extensionEvidence] })
  }
  if (/\\tencent\\(xwechat\\log|wxwork\\log|wemeet\\global\\logs)\\/.test(lowerPath) && ['.log', '.xlog'].includes(extension)) {
    return audited({ kind: 'log-file', what: '通讯或会议软件自动记录的运行诊断日志。',
      result: '删除不影响聊天记录、文件与账号，软件会继续写入新日志。', confidence: 0.96,
      evidence: ['位于软件专用日志目录', extensionEvidence] })
  }
  if (/\\microsoft\\office\\16\.0\\wef\\/.test(lowerPath)) {
    return audited({ kind: 'application-cache', what: 'Microsoft Office 加载项保存的网页资源缓存。',
      result: '不影响本地文档和 Office 设置，重新打开加载项时会重新生成。', confidence: 0.95,
      evidence: ['位于 Office Wef 网页缓存目录', extensionEvidence] })
  }
  if (/\\(bilibili|dingtalk|larkshell|cursor|windsurf|claude|obsidian|figma|postman|slack|github desktop|baidunetdisk|adrive|kook|coze)\\(cache|code cache|gpucache)\\/.test(lowerPath)
    || /\\quarkclouddrive\\user data\\default\\(cache|code cache|gpucache)\\/.test(lowerPath)
    || /\\lenovo\\devicecenter\\cefcache\\(cache|code cache)\\/.test(lowerPath)
    || /\\tencent\\wxwork\\radium\\cache\\/.test(lowerPath)
    || /\\tencent\\qqmusic\\webcache\\/.test(lowerPath)
    || /\\spotify\\data\\/.test(lowerPath)
    || /\\epicgameslauncher\\saved\\webcache(?:_\d+)?\\/.test(lowerPath)
    || /\\battle\.net\\browsercache\\/.test(lowerPath)
    || /\\riot games\\riot client\\data\\cache\\/.test(lowerPath)
    || /\\kingsoft\\wps office\\cache\\/.test(lowerPath)
    || /\\adobe\\common\\media cache files\\/.test(lowerPath)) {
    return audited({ kind: 'application-cache', what: '桌面软件保存的可重建界面、网页或媒体缓存。',
      result: '不影响账号、文档与个人设置，再次使用时软件会按需重新生成。', confidence: 0.95,
      evidence: ['位于已核对的软件专用缓存目录', extensionEvidence] })
  }
  if (/\\(electron|electron-builder)\\cache\\/.test(lowerPath)
    || /\\pnpm-cache\\/.test(lowerPath)
    || /\\yarn\\cache\\/.test(lowerPath)
    || /\\uv\\cache\\/.test(lowerPath)
    || /\\nuget\\v3-cache\\/.test(lowerPath)
    || /\\go-build\\/.test(lowerPath)
    || /\\pypoetry\\cache\\/.test(lowerPath)
    || /\\\.bun\\install\\cache\\/.test(lowerPath)
    || /\\composer\\files\\/.test(lowerPath)
    || /\\code\\cacheddata\\/.test(lowerPath)
    || /\\jetbrains\\[^\\]+\\caches\\/.test(lowerPath)
    || /\\google\\androidstudio[^\\]*\\caches\\/.test(lowerPath)) {
    return audited({ kind: 'application-cache', what: '开发工具或 IDE 保存的下载缓存与可重建索引缓存。',
      result: '不影响项目源码与设置，下次构建或打开项目时会按需重新下载或重建索引。', confidence: 0.96,
      evidence: ['位于已核对的开发工具缓存目录', extensionEvidence] })
  }
  return null
}

function createExplanation({ kind, what, result, source = 'local-rule', confidence, evidence }) {
  return annotateExplanation({
    kind,
    what,
    result,
    source,
    confidence: Number(confidence.toFixed(2)),
    evidence: [...new Set(evidence.filter(Boolean))]
  })
}

function isProvenRegenerable(extension) {
  return REGENERABLE_CACHE_EXTENSIONS.has(extension)
}

function unprovenCacheExplanation(extension, evidence) {
  return createExplanation({
    kind: 'unknown',
    what: '看起来在缓存或临时目录里，但看不出它到底是什么。',
    result: '可能只是能重新生成的缓存，也可能存着设置、进度或资料，现在还说不准。',
    confidence: 0.32,
    evidence: [...evidence, extension ? `扩展名 ${extension} 不能证明这是可再生缓存` : '没有扩展名']
  })
}

function browserNameFor(targetPath) {
  if (targetPath.includes('\\google\\chrome\\')) return 'Chrome'
  if (targetPath.includes('\\microsoft\\edge\\')) return 'Edge'
  if (targetPath.includes('\\mozilla\\firefox\\') || targetPath.includes('\\firefox\\profiles\\')) return 'Firefox'
  return '浏览器'
}

function explainFile({ name, path: targetPath, type, parentWhat, parentResult } = {}) {
  const resolvedName = String(name || winPath.basename(String(targetPath || '')) || '未知文件')
  const lowerName = resolvedName.toLowerCase()
  const lowerPath = winPath.normalize(String(targetPath || resolvedName)).toLowerCase()
  const extension = winPath.extname(lowerName)
  const extensionEvidence = extension ? `扩展名为 ${extension}` : ''
  const inTempDirectory = /\\(temp|tmp)(\\|$)/i.test(lowerPath)
  const hasNameToken = (pattern) => pattern.test(lowerName)

  if (type === 'folder') {
    const folderSpecific = lowerName.includes('baidunetdiskdownload') || /\\baidunetdiskdownload(?:\\|$)/i.test(lowerPath)
      ? {
          what: '百度网盘的本地下载目录，用来保存下载到电脑的文件，不是普通缓存。',
          result: '删除会移除已下载到本机的资料，先确认文件是否仍需要；不建议整夹删除。',
          evidence: '目录名称匹配百度网盘下载目录'
        }
      : lowerName.includes('迅雷云盘') || /\\迅雷云盘(?:\\|$)/i.test(lowerPath)
        ? {
            what: '迅雷云盘的本地文件目录，用来保存下载或同步到电脑的资料。',
            result: '删除可能移除本地下载或同步文件，先确认资料是否已备份；不建议整夹删除。',
            evidence: '目录名称匹配迅雷云盘目录'
          }
        : lowerName.includes('电脑管家迁移文件') || /\\电脑管家迁移文件(?:\\|$)/i.test(lowerPath)
          ? {
              what: '电脑管家的应用迁移工作目录，用来暂存迁移过程中的应用文件，不是游戏管理目录。',
              result: '迁移完成并确认不需要回退后再处理；迁移进行中不要删除，不建议整夹删除。',
              evidence: '目录名称匹配电脑管家迁移目录'
            }
          : lowerName.includes('微信web开发者工具') || /\\微信web开发者工具(?:\\|$)/i.test(lowerPath)
            ? {
                what: '微信开发者工具的程序或工作目录，用于小程序开发、调试和预览。',
                result: '删除可能导致开发工具或项目工作环境无法使用；需要移除请使用卸载入口。',
                evidence: '目录名称匹配微信开发者工具'
              }
            : /\\microsoft\\edge\\application(?:\\|$)/i.test(lowerPath)
              ? {
                  what: 'Microsoft Edge 浏览器的程序目录，用于保存浏览器本体和运行组件。',
                  result: '删除可能导致浏览器无法运行；需要移除请使用系统卸载入口。',
                  evidence: '路径匹配 Microsoft Edge Application 目录'
                }
            : null
    if (folderSpecific) {
      return createExplanation({ kind: 'application-folder', ...folderSpecific, source: 'narrow-folder-rule', evidence: [folderSpecific.evidence], confidence: 0.99 })
    }
    const folderPurpose = describeSoftwarePurpose({ name: resolvedName })
    const fileLikeSuffix = knownFileExtensions.has(extension)
    const stemPurpose = fileLikeSuffix
      ? describeSoftwarePurpose({ name: winPath.basename(resolvedName, extension) })
      : folderPurpose
    const purposeExistsWithoutSuffix = !fileLikeSuffix || (
      stemPurpose.purposeConfidence >= 0.9 && stemPurpose.purposeCategory === folderPurpose.purposeCategory
    )
    if (folderPurpose.purposeConfidence >= 0.9 && purposeExistsWithoutSuffix) {
      const folderKind = folderPurpose.purposeCategory === 'game'
        ? '游戏文件夹'
        : /\\(program files(?: \(x86\))?|windowsapps)(\\|$)/i.test(targetPath) ? '应用程序目录' : '应用相关文件夹'
      return createExplanation({
        kind: 'application-folder',
        what: `${resolvedName}是${folderPurpose.purposeLabel}，这是它的${folderKind}，用于保存相关程序、资源或数据。`,
        result: '这里可能包含应用程序、资源和设置，不建议整夹删除；需要移除应用时请使用系统卸载入口。',
        confidence: Math.min(0.98, folderPurpose.purposeConfidence),
        evidence: ['目录名称与已识别应用功能匹配', `应用分类为${folderPurpose.purposeLabel}`]
      })
    }
  }

  if (type !== 'folder') {
    const auditedCache = explainAuditedCachePath(lowerPath, extension, extensionEvidence)
    if (auditedCache) return auditedCache
  }

  const componentExtensions = new Set(['.exe', '.dll', '.sys', '.node', '.pyd', '.ocx'])
  if (componentExtensions.has(extension)) {
    const componentName = winPath.basename(resolvedName, extension)
    const componentPurpose = describeSoftwarePurpose({ name: componentName, location: targetPath })
    if (componentPurpose.purposeConfidence >= 0.75 && componentPurpose.purposeCategory !== 'software') {
      return createExplanation({
        kind: extension === '.exe' ? 'executable' : 'program-resource',
        what: componentPurpose.purposeSummary,
        result: '这是相关软件的功能组件，不建议单独删除；需要移除请使用所属软件的卸载或更新入口。',
        confidence: componentPurpose.purposeConfidence,
        evidence: ['组件名称与本地用途规则匹配', extensionEvidence]
      })
    }
  }

  if (lowerPath.includes('\\windows\\softwaredistribution\\download')) {
    return createExplanation({
      kind: 'windows-update-cache',
      what: 'Windows 更新下载缓存，用于暂存系统更新安装文件。',
      result: '删除后 Windows 可能在下次更新时重新下载；是否可清理由安全规则决定。',
      confidence: 0.99,
      evidence: ['位于 Windows SoftwareDistribution\\Download 目录', extensionEvidence]
    })
  }

  if (['.crdownload', '.part', '.partial', '.download'].includes(extension)) {
    return createExplanation({
      kind: 'partial-download',
      what: '尚未完成的下载文件。',
      result: '如果下载仍在进行，删除会中断下载；否则通常只是未完成的残留。',
      confidence: 0.97,
      evidence: [extensionEvidence]
    })
  }

  const isProgramClassExtension = PROGRAM_CLASS_EXTENSIONS.has(extension)
  if (!isProgramClassExtension &&
    (extension === '.dmp' || lowerPath.includes('\\crashdumps\\') || hasNameToken(/(^|[._ -])(crash|dump)([._ -]|$)/i))) {
    return createExplanation({
      kind: 'crash-dump',
      what: '程序或系统崩溃时生成的内存转储，用于排查故障。',
      result: '删除会失去这次崩溃的诊断信息，但不会修复或损坏原程序。',
      confidence: extension === '.dmp' || lowerPath.includes('\\crashdumps\\') ? 0.97 : 0.78,
      evidence: [extensionEvidence, lowerPath.includes('\\crashdumps\\') ? '路径包含 CrashDumps' : '文件名包含 crash 或 dump']
    })
  }

  if (extension === '.etl') {
    return createExplanation({
      kind: 'trace-log',
      what: 'Windows 或软件生成的事件跟踪日志，用于性能和故障诊断。',
      result: '删除会失去历史诊断记录；是否可清理由所在位置和安全规则决定。',
      confidence: 0.96,
      evidence: [extensionEvidence]
    })
  }

  if (extension === '.log' || hasNameToken(/(^|[._ -])logs?([._ -]|$)/i)) {
    return createExplanation({
      kind: 'log-file',
      what: '软件运行日志，记录启动、错误或操作过程。',
      result: '删除会失去历史记录，软件之后通常会继续生成新日志。',
      confidence: extension === '.log' ? 0.94 : 0.74,
      evidence: [extensionEvidence, extension !== '.log' ? '文件名包含 log' : '']
    })
  }

  const shaderTokenInName = /shader.?cache|ushaderprecache|shaderprecache/i.test(lowerName)
  if (/shader.?cache|ushaderprecache|shaderprecache/i.test(lowerPath)) {
    if (!isProvenRegenerable(extension) && !shaderTokenInName) {
      return unprovenCacheExplanation(extension, ['所在目录包含 shader cache'])
    }
    return createExplanation({
      kind: 'shader-cache',
      what: '游戏或图形程序生成的着色器缓存，用于减少画面编译等待。',
      result: '删除后通常会重新生成，首次启动游戏或进入场景时可能出现短暂卡顿。',
      confidence: 0.96,
      evidence: ['名称或路径包含 shader cache']
    })
  }

  const npmCachePath = lowerPath.match(/\\npm-cache\\_cacache\\(.+)$/)
  if (npmCachePath && require('./cache-file-layout').cacheFileLayoutAllows('npm-cacache', npmCachePath[1])) {
    return createExplanation({
      kind: 'application-cache',
      what: 'npm 保存的下载缓存。',
      result: '需要时 npm 会重新下载。离线安装可能需要这些缓存。',
      confidence: 0.98,
      evidence: ['位于 npm 下载缓存目录，文件路径符合 npm 缓存布局']
    })
  }

  const browserName = browserNameFor(lowerPath)
  const inBrowserDirectory = browserName !== '浏览器'
  if (inBrowserDirectory && /\\(gpu.?cache)(\\|$)/i.test(lowerPath)) {
    if (!isProvenRegenerable(extension)) return unprovenCacheExplanation(extension, [`位于 ${browserName} GPUCache`])
    return createExplanation({
      kind: 'browser-gpu-cache',
      what: `${browserName} 的图形渲染缓存，用于加快网页图形内容显示。`,
      result: '删除后浏览器会按需重新生成，首次打开部分网页可能稍慢。',
      confidence: 0.98,
      evidence: [`路径属于 ${browserName}`, '目录名为 GPUCache']
    })
  }

  if (inBrowserDirectory && /\\code cache(\\|$)/i.test(lowerPath)) {
    if (!isProvenRegenerable(extension)) return unprovenCacheExplanation(extension, [`位于 ${browserName} Code Cache`])
    return createExplanation({
      kind: 'browser-code-cache',
      what: `${browserName} 保存的网页脚本编译缓存，用于加快网页运行。`,
      result: '删除后浏览器会按需重新生成，首次加载网页脚本可能稍慢。',
      confidence: 0.98,
      evidence: [`路径属于 ${browserName}`, '目录名为 Code Cache']
    })
  }

  if (inBrowserDirectory && (/\\cache(\\|$)/i.test(lowerPath) || /\\cache2(\\|$)/i.test(lowerPath))) {
    if (!isProvenRegenerable(extension)) return unprovenCacheExplanation(extension, [`位于 ${browserName} 缓存目录`])
    return createExplanation({
      kind: 'browser-cache',
      what: `${browserName} 保存的网页临时缓存，用于加快网页再次打开。`,
      result: '删除后浏览器会重新下载需要的内容，登录信息和收藏夹通常不受影响。',
      confidence: 0.97,
      evidence: [`路径属于 ${browserName}`, '路径位于浏览器缓存目录']
    })
  }

  if (/thumb(cache|nail)|thumbnail/i.test(lowerPath)) {
    if (!isProvenRegenerable(extension)) return unprovenCacheExplanation(extension, ['名称或路径包含 thumb 或 thumbnail'])
    return createExplanation({
      kind: 'thumbnail-cache',
      what: '图片或视频的缩略图缓存，用于快速显示预览。',
      result: '删除后系统或软件会按需重新生成，首次浏览文件夹时可能稍慢。',
      confidence: 0.93,
      evidence: ['名称或路径包含 thumb 或 thumbnail', extensionEvidence]
    })
  }

  if (extension === '.msu' || (hasNameToken(/(^|[._ -])(update|patch|upgrade)([._ -]|$)/i) && ['.exe', '.msi', '.cab', '.zip', '.tmp'].includes(extension))) {
    return createExplanation({
      kind: 'update-package',
      what: '软件或系统的更新安装文件。',
      result: '删除后再次更新时可能需要重新下载；已安装的更新通常不会因此卸载。',
      confidence: extension === '.msu' ? 0.96 : 0.82,
      evidence: [extensionEvidence, extension !== '.msu' ? '文件名包含 update、patch 或 upgrade' : '']
    })
  }

  const installerExtension = ['.msi', '.msix', '.appx', '.appxbundle'].includes(extension)
  const installerName = hasNameToken(/(^|[._ -])(setup|installer|install)([._ -]|$)/i)
  if (installerExtension || (extension === '.exe' && installerName)) {
    return createExplanation({
      kind: 'installer',
      what: '软件安装程序，用于安装、修复或升级软件。',
      result: '删除后无法再用这个安装包安装软件，需要时可能要重新下载。',
      confidence: installerExtension ? 0.96 : 0.88,
      evidence: [extensionEvidence, installerName ? '文件名包含 setup、installer 或 install' : '']
    })
  }

  if (['.bak', '.old'].includes(extension) || hasNameToken(/(^|[._ -])(backup|bak)([._ -]|$)/i)) {
    return createExplanation({
      kind: 'backup-file',
      what: '软件或用户保存的备份、旧版本文件。',
      result: '删除后将失去用于恢复旧版本的副本，建议先确认原文件正常。',
      confidence: ['.bak', '.old'].includes(extension) ? 0.9 : 0.72,
      evidence: [extensionEvidence, !['.bak', '.old'].includes(extension) ? '文件名包含 backup 或 bak' : '']
    })
  }

  if (['.tmp', '.temp'].includes(extension) || lowerName.startsWith('~')) {
    return createExplanation({
      kind: 'temporary-file',
      what: '软件工作过程中生成的临时文件。',
      result: '关闭相关软件后通常不再需要；正在使用的文件可能无法处理。',
      confidence: inTempDirectory ? 0.9 : 0.76,
      evidence: [extensionEvidence || '文件名以 ~ 开头', inTempDirectory ? '位于临时目录' : '']
    })
  }

  if (/\\cache(d)?(\\|$)/i.test(lowerPath) || hasNameToken(/(^|[._ -])cache([._ -]|$)/i)) {
    if (!isProvenRegenerable(extension)) {
      return unprovenCacheExplanation(extension, ['名称或路径包含 cache'])
    }
    return createExplanation({
      kind: 'application-cache',
      what: '软件缓存数据，用于减少重复加载或计算。',
      result: '许多缓存可以重新生成，但是否可清理由所在位置和安全规则决定。',
      confidence: /\\cache(d)?(\\|$)/i.test(lowerPath) ? 0.83 : 0.67,
      evidence: ['名称或路径包含 cache', extensionEvidence]
    })
  }

  if (['.zip', '.7z', '.rar', '.tar', '.gz'].includes(extension)) {
    return createExplanation({
      kind: 'archive',
      what: '压缩归档文件，可能包含安装文件、备份或用户资料。',
      result: '删除会丢失压缩包中的内容；如果已经解压且确认无用，再考虑处理。',
      confidence: 0.94,
      evidence: [extensionEvidence]
    })
  }

  if (['.iso', '.img', '.vhd', '.vhdx'].includes(extension)) {
    return createExplanation({
      kind: 'disk-image',
      what: '光盘或磁盘镜像文件，常用于安装系统、软件或保存完整磁盘内容。',
      result: '删除后将无法继续挂载或使用该镜像，需要时可能要重新下载或制作。',
      confidence: 0.95,
      evidence: [extensionEvidence]
    })
  }

  if (['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.md'].includes(extension)) {
    return createExplanation({
      kind: 'document',
      what: '用户文档或文本资料。',
      result: '删除会丢失其中的资料，请确认已不需要或已有备份。',
      confidence: 0.92,
      evidence: [extensionEvidence]
    })
  }

  if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.mp4', '.mkv', '.avi', '.mov', '.mp3', '.wav', '.flac'].includes(extension)) {
    return createExplanation({
      kind: 'media-file',
      what: '图片、视频或音频媒体文件。',
      result: '删除会丢失媒体内容，请先预览并确认是否已经备份。',
      confidence: 0.94,
      evidence: [extensionEvidence]
    })
  }

  if (extension === '.exe') {
    return createExplanation({
      kind: 'executable',
      what: 'Windows 可执行程序，可能是软件本体、工具或安装程序。',
      result: '直接删除可能导致相关软件无法运行；应先确认所属软件和所在位置。',
      confidence: 0.8,
      evidence: [extensionEvidence]
    })
  }

  if (inTempDirectory) {
    if (!isProvenRegenerable(extension)) {
      return unprovenCacheExplanation(extension, ['位于 Temp 或 tmp 临时目录'])
    }
    return createExplanation({
      kind: 'temporary-directory-item',
      what: '位于临时目录中的软件工作数据，具体来源无法仅凭名称确认。',
      result: '通常由软件临时生成，但仍应以危险等级和文件是否正在使用为准。',
      source: 'directory-rule',
      confidence: 0.62,
      evidence: ['位于 Temp 或 tmp 临时目录', extensionEvidence]
    })
  }

  if (parentWhat) {
    return createExplanation({
      kind: type === 'folder' ? 'known-directory' : 'parent-context',
      what: parentWhat,
      result: parentResult || '请结合所在位置和危险等级判断是否处理。',
      source: 'directory-rule',
      confidence: 0.56,
      evidence: ['根据所在目录的扫描规则判断']
    })
  }

  return createExplanation({
    kind: 'unknown',
    what: '暂时看不出它是干什么用的。',
    result: '可能只是缓存，也可能存着设置、进度或资料，现在还说不准。',
    source: 'unknown',
    confidence: 0.2,
    evidence: [extensionEvidence]
  })
}

function summaryLead(explanation) {
  const what = String(explanation?.what || '一个暂时无法确认来源的文件')
    .trim()
    .replace(/[。；;，,\s]+$/u, '')
  return what.startsWith('这是') ? what : `这是${what}`
}

function buildPlainSummary(explanation = {}, risk = 'caution') {
  const lead = summaryLead(explanation)
  const kind = explanation.kind || 'unknown'

  if (risk === 'forbidden') {
    return `${lead}，不建议删除，否则可能丢失资料或影响相关软件。`
  }
  if (explanation.source === 'context-rule') return `${lead}，${explanation.result}`

  if (kind === 'partial-download') {
    return `${lead}，如果不打算继续下载，建议删除；下载还在进行就不要删。`
  }

  if (['crash-dump', 'trace-log', 'log-file'].includes(kind)) {
    return `${lead}，如果不需要用它排查问题，建议删除。`
  }

  if (['windows-update-cache', 'update-package'].includes(kind)) {
    return `${lead}，更新完成后建议删除，需要时会重新下载。`
  }

  if (kind === 'installer') {
    return `${lead}，如果软件已经装好，以后也不用这个安装包重装，建议删除。`
  }

  if (kind === 'backup-file') {
    return `${lead}，不建议直接删除，先确认原文件正常并且不再需要恢复旧版本。`
  }

  if (kind === 'archive') {
    return `${lead}，不建议直接删除，先确认里面的内容已经解压或不再需要。`
  }

  if (kind === 'disk-image') {
    return `${lead}，不建议直接删除，先确认以后不再需要安装、挂载或恢复其中的内容。`
  }

  if (kind === 'document') {
    return `${lead}，不建议直接删除，先打开确认内容并检查是否已有备份。`
  }

  if (kind === 'media-file') {
    return `${lead}，不建议直接删除，先预览并确认已经备份。`
  }

  if (kind === 'executable') {
    return `${lead}，不建议直接删除，先确认它属于哪个软件，否则软件可能无法运行。`
  }

  if (kind === 'unknown') {
    return `${lead}，先别删，可以用“AI 进一步识别”看看它是什么。`
  }

  const regenerableKinds = new Set([
    'shader-cache',
    'browser-gpu-cache',
    'browser-code-cache',
    'browser-cache',
    'thumbnail-cache',
    'temporary-file',
    'application-cache',
    'temporary-directory-item'
  ])

  if (regenerableKinds.has(kind)) {
    if (risk === 'safe') {
      const closeSoftware = ['temporary-file', 'temporary-directory-item'].includes(kind)
        ? '关闭相关软件后'
        : ''
      return `${lead}，${closeSoftware}建议删除，需要时会自动生成。`
    }
    return `${lead}，不建议直接删除，先确认它属于哪个软件并关闭相关软件。`
  }

  if (risk === 'safe') {
    return `${lead}，建议删除；如果相关软件正在使用它，先关闭软件。`
  }

  return `${lead}，不建议直接删除，先确认它是否还需要。`
}

const { enrichExplanation } = require('./file-context')
const { plainLanguage } = require('./plain-language')
module.exports = {
  explainFile: input => {
    const explanation = annotateExplanation(enrichExplanation(input, explainFile(input)), { type: input?.type || 'file' })
    return { ...explanation, what: plainLanguage(explanation.what), result: plainLanguage(explanation.result) }
  },
  buildPlainSummary
}
