// Plain-language copy for the file explanation dialog.
// The dialog always answers three questions in the same order:
//   是什么（what） / 删了会怎样（impact） / 建议（advice）
// `what` still comes from the explanation rules; this module owns the other two so
// every surface (dialog, delete confirmation) reads the same consequence/advice pair.
// Text here must stay at the level of "有常识但不专业" readers: say what happens to
// THIS file, never the evidence chain that produced the conclusion.

const CACHE_KINDS = new Set(['browser-cache', 'browser-code-cache', 'browser-gpu-cache', 'shader-cache', 'thumbnail-cache',
  'application-cache', 'temporary-file', 'temporary-directory-item', 'windows-update-cache'])

// Consequence only: what the user loses or notices after the file is gone.
const impacts = {
  'browser-cache': '网页下次打开会慢一点；登录状态和收藏夹不受影响。',
  'browser-code-cache': '网页下次打开会慢一点；登录状态和收藏夹不受影响。',
  'browser-gpu-cache': '网页里的图片和动画下次会慢一点才显示；登录状态和收藏夹不受影响。',
  'shader-cache': '游戏下次启动要重新准备画面，第一次进场景可能有点卡。',
  'thumbnail-cache': '图片和视频的预览要重新生成，第一次翻文件夹会慢一点。',
  'temporary-file': '正在用它干活的软件可能删不掉；不用的临时文件删掉不影响别的资料。',
  'temporary-directory-item': '正在用它干活的软件可能删不掉；不用的临时文件删掉不影响别的资料。',
  'application-cache': '这个软件下次启动要重新准备一部分数据，可能慢一点；设置和账号通常不受影响。',
  'windows-update-cache': '已经装好的更新不会因此卸载；以后再更新可能要重新下载。',
  'update-package': '已经装好的更新不会因此卸载；以后再更新可能要重新下载。',
  installer: '删了以后想重装这个软件，得重新下载安装包。',
  'crash-dump': '这次故障的记录会没了；软件本身不会坏。',
  'trace-log': '这次故障的记录会没了；软件本身不会坏。',
  'log-file': '软件过去的运行记录会没了；软件本身不会坏，之后还会写新日志。',
  'partial-download': '已下载的部分会被丢掉；如果还在下载，这次下载会中断。',
  'backup-file': '会少一份可以用来恢复的旧副本。',
  archive: '压缩包里的东西会一起没了。',
  'disk-image': '以后不能再拿它装系统、装软件，也不能挂载。',
  document: '里面的内容会没了；回收站还能找回，清空后就找不回了。',
  'media-file': '照片或视频会没了；回收站还能找回，清空后就找不回了。',
  executable: '用到它的软件可能打不开，或者少一部分功能。',
  'program-resource': '用到它的软件可能打不开，或者少一部分功能。',
  'software-config': '软件里的设置可能被重置，也可能下次打不开。',
  'software-plugin': '用到这个插件的功能会失效。',
  'development-dependency': '对应项目可能跑不起来，版本记录也会少。',
  'development-data': '项目或模拟设备里的数据可能丢。',
  'development-source': '这份源码或构建说明会没了。',
  'system-data': '可能影响系统正常运行，或者某些显示、声音、更新功能。',
  'security-data': '可能再也登不上账号，或者丢掉密钥。',
  'account-data': '可能丢掉登录状态、历史记录或本地资料。',
  'chat-data': '可能丢掉聊天记录和附件。',
  'cloud-data': '本机删了可能同步到云端和其他设备。',
  'game-save': '可能丢掉游戏进度。',
  database: '可能丢掉里面的数据，或者软件下次打不开。',
  'license-data': '可能丢掉许可证信息。',
  'virtual-disk': '虚拟机里的系统、软件和资料会一起没。',
  'design-project': '可编辑的项目内容会没了，只剩导出过的成品。',
  'personal-data': '里面的资料会一起没了。',
  folder: '整个文件夹连同里面的东西都会没。',
  unknown: '现在还说不准：可能只是缓存，也可能存着设置、进度或资料。'
}

const adviceByKind = {
  'browser-cache': '可以清。清完下次打开网页会稍微慢一点。',
  'browser-code-cache': '可以清。清完下次打开网页会稍微慢一点。',
  'browser-gpu-cache': '可以清。清完网页画面会稍微慢一点。',
  'shader-cache': '可以清，先关掉游戏再清；游戏之后会自己重新准备。',
  'thumbnail-cache': '可以清。清完第一次翻文件夹会稍慢。',
  'temporary-file': '先关掉正在用的软件再清；删不掉就说明还有程序在用它。',
  'temporary-directory-item': '先关掉正在用的软件再清；删不掉就说明还有程序在用它。',
  'application-cache': '确认这个软件没在用、也不介意下次启动慢一点，就可以清。',
  'windows-update-cache': '更新装完就可以清，以后需要时系统会重新下载。',
  'update-package': '更新装完就可以清，以后需要时系统会重新下载。',
  installer: '软件已经装好、以后也不用这个包重装，就可以删。',
  'crash-dump': '不打算找人排查这次问题，就可以删。',
  'trace-log': '不打算找人排查这次问题，就可以删。',
  'log-file': '不打算找人排查问题，就可以删。',
  'partial-download': '不打算继续下载了就删；还在下载就先别动。',
  'backup-file': '先确认现在的文件是好的、旧副本也确实用不上了，再删。',
  archive: '先确认里面的东西已经解压出来，或者确实不需要了，再删。',
  'disk-image': '先确认以后不再需要它，再删。',
  document: '先打开看一眼，确认有备份，再删。',
  'media-file': '先看一眼，确认已经备份，再删。',
  executable: '别单独删。要卸载软件，用系统或软件自带的卸载。',
  'program-resource': '别单独删。要卸载软件，用系统或软件自带的卸载。',
  'software-config': '别删。要改设置，在软件里面改。',
  'software-plugin': '别在这里删。要关掉插件，用软件自己的插件管理。',
  'development-dependency': '别删。要清理依赖，用项目自己的包管理命令。',
  'development-data': '别删。先确认项目或模拟设备里不再需要它。',
  'system-data': '别删。要清理就用 Windows 自带的设置或工具。',
  'security-data': '别删，先另外备份一份。要换密钥请在对应软件里操作。',
  'account-data': '别在这里删。要清登录状态，在浏览器或软件里退出登录。',
  'chat-data': '别删。要清聊天记录，在聊天软件里面清。',
  'cloud-data': '别在这里删。要腾本机空间，用网盘自己的“释放空间”。',
  'game-save': '别删。要清存档，在游戏里面操作。',
  database: '别删。要处理，用软件自己的设置或备份功能。',
  'license-data': '别删。',
  'virtual-disk': '别删。要处理，用虚拟机软件自己的管理功能。',
  'design-project': '别删，先导出成品或另存一份。',
  'personal-data': '别整夹删。先打开看看里面有什么，再挑不需要的。',
  folder: '别整夹删。先打开看看里面有什么，再挑不需要的。',
  unknown: '先别删。想知道它是什么，点下面的“AI 进一步识别”。'
}

// Advice for files the policy already refuses to delete. Phrased by where the file
// lives, because "别手动删" alone does not tell the user what to do instead.
const blockedAdvice = {
  system: '别删。要清理就用 Windows 自带的设置或工具。',
  cache: '别手动删。要清就到“日常清理”里清，那里会按安全规则处理。',
  application: '别手动删。要卸载或更新，用软件自己的卸载或系统设置。',
  data: '别在这里删。先确认它是什么、有没有备份；要清就到对应软件里处理。',
  unknown: adviceByKind.unknown
}

const DEFAULT_ADVICE = '不确定就先别删；确认不需要了再处理。'
// Your own photo or document can sit inside a software folder; "uninstall the app" is
// the wrong answer for it, and so is deleting it by hand.
const USER_CONTENT_KINDS = new Set(['document', 'media-file', 'design-project', 'personal-data'])
const ADVICE_LEAD = /^(?:建议|不建议|请|先|可以先|需要先|注意|最好|不要仅凭)/u
const ADVICE_ANYWHERE = /(?:建议|请|删除前|最好|注意)/u
const SENTENCE = /[^。！？\n]+[。！？]?/gu

function withoutAdvice(text) {
  const sentences = String(text || '').match(SENTENCE)?.map(sentence => sentence.trim()).filter(Boolean) || []
  const kept = sentences.filter(sentence => !ADVICE_LEAD.test(sentence) && !ADVICE_ANYWHERE.test(sentence))
  return kept.join('')
}

// `roleKind` is what the explanation rules recognized; `kind` is only file/folder.
function copyKind(item = {}) {
  return item.roleKind || item.kind || 'unknown'
}

// "照片或视频会没了" is wrong for an mp3: name the thing that is actually lost.
function mediaImpact(what = '') {
  const text = String(what)
  if (/音频|音乐|录音|歌曲/.test(text)) return '这段录音或音乐就没了；回收站还能找回，清空后就找不回了。'
  if (/视频|影片/.test(text)) return '这个视频就没了；回收站还能找回，清空后就找不回了。'
  if (/图片|照片|截图/.test(text)) return '这张图片就没了；回收站还能找回，清空后就找不回了。'
  return ''
}

// Consequence for THIS file. A context-rich rule (verified identity, embedded manifest)
// knows more than this table does, so its own consequence wins; the table covers the
// common cases whose rule text only describes the file or mixes in advice.
function plainImpact(item = {}) {
  const kind = copyKind(item)
  const specific = item.source && item.source !== 'local-rule' ? withoutAdvice(item.result || '') : ''
  if (specific.length >= 8) return specific
  if (kind === 'media-file') {
    const media = mediaImpact(item.what)
    if (media) return media
  }
  if (impacts[kind]) return impacts[kind]
  const derived = withoutAdvice(item.impact || item.result || item.reason || '')
  return derived || '现在还说不准删了会有什么后果。'
}

function mediaAdvice(what = '') {
  if (/音频|音乐|录音|歌曲/.test(String(what))) return '先听一遍，确认已经备份，再删。'
  return ''
}

function plainAdvice(item = {}) {
  const kind = copyKind(item)
  if (item.canDelete !== true) {
    // An unproven file is not "safe to remove", but telling the user to uninstall a
    // program is just as wrong: send them to recognition instead.
    if (kind === 'unknown') return adviceByKind.unknown
    if (USER_CONTENT_KINDS.has(kind) && item.contentKind === 'application') return '别单独删。它在软件管理的目录里，删了可能影响那个软件；要清空间用“日常清理”。'
    return blockedAdvice[item.contentKind] || item.actionReason || DEFAULT_ADVICE
  }
  if (kind === 'media-file') {
    const media = mediaAdvice(item.what)
    if (media) return media
  }
  return adviceByKind[kind] || DEFAULT_ADVICE
}

function plainFileCopy(item = {}) {
  return { impact: plainImpact(item), advice: plainAdvice(item) }
}

module.exports = { plainFileCopy, plainImpact, plainAdvice, CACHE_KINDS }
