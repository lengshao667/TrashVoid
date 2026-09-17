const path = require('node:path')

function displayName(input) {
  return String(input?.name || input?.productName || path.basename(input?.executablePath || '', '.exe') || '这个软件').trim()
}

function normalizedText(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[_.-]+/g, ' ')
}

const PURPOSE_RULES = [
  {
    category: 'science', label: '数据分析与绘图', confidence: 0.98,
    pattern: /\borigin\s*pro\b|\boriginlab\b/,
    summary: (name) => `${name} 是用于分析实验数据、拟合曲线和绘制科研图表的工具。`
  },
  {
    category: 'recording', label: '录屏与直播', confidence: 0.98,
    pattern: /\bobs(?: studio|64|32)?\b|\bbandicam\b/,
    summary: (name) => `${name} 是用于屏幕录制、直播和混合画面与声音的工具。`
  },
  {
    category: 'game-platform', label: '游戏平台', confidence: 0.99,
    pattern: /\bsteam\b|\bepic games launcher\b|\bepicgameslauncher\b|battle net|battlenet|ubisoft connect|\buplay\b|\bea app\b|\beadesktop\b|\borigin\b|gog galaxy|wegame|战网|完美世界竞技平台|xbox app/,
    summary: (name) => `${name} 是用于购买、下载、更新和启动电脑游戏的游戏平台。`
  },
  {
    category: 'game', label: '游戏', confidence: 0.93,
    pattern: /hogwarts\s*legacy|霍格沃茨|elden ring|cyberpunk 2077|minecraft|原神|崩坏|绝区零|zenless\s*zone\s*zero|英雄联盟|league of legends|valorant|绝地求生/,
    summary: (name) => `${name} 是安装在电脑上的游戏，用于本地游玩或连接游戏服务。`
  },
  {
    category: 'music-platform', label: '音乐平台', confidence: 0.99,
    pattern: /网易云音乐|cloudmusic|netease music|qq音乐|qqmusic|酷狗|kugou|酷我|kuwo|spotify|apple music|foobar2000|musicbee/,
    summary: (name) => `${name} 是用于播放、搜索和管理音乐的音乐平台。`
  },
  {
    category: 'video-editor', label: '视频剪辑工具', confidence: 0.99,
    pattern: /剪映|jianying|capcut|adobe premiere|premiere pro|davinci resolve|filmora|vegas pro|avidemux/,
    summary: (name) => `${name} 是用于视频剪辑、添加字幕和制作成片的视频编辑工具。`
  },
  {
    category: 'media', label: '影音软件', confidence: 0.96,
    pattern: /腾讯视频|爱奇艺|iqiyi|优酷|youku|哔哩哔哩|bilibili|vlc|potplayer|mpv|windows media player|kodi/,
    summary: (name) => `${name} 是用于播放或观看视频、音频内容的影音软件。`
  },
  {
    category: 'office', label: '办公软件', confidence: 0.98,
    pattern: /microsoft office|office 家庭|\bwinword\b|microsoft word|microsoft excel|powerpoint|\bwps\b|libreoffice|openoffice|adobe acrobat|foxit|福昕/,
    summary: (name) => `${name} 是用于文档、表格、演示文稿或 PDF 处理的办公软件。`
  },
  {
    category: 'browser', label: '浏览器', confidence: 0.99,
    pattern: /google chrome|\bchrome\b|microsoft edge|\bmsedge\b|firefox|brave|vivaldi|opera|360安全浏览器|360极速浏览器|夸克浏览器/,
    summary: (name) => `${name} 是用于访问网站和使用网页应用的浏览器。`
  },
  {
    category: 'development', label: '开发工具', confidence: 0.99,
    pattern: /微信开发者工具|wechat devtools|miniprogram devtools/,
    summary: (name) => `${name} 是用于开发、调试和预览微信小程序的开发工具。`
  },
  {
    category: 'communication', label: '聊天与会议', confidence: 0.98,
    pattern: /微信|wechat|weixin|腾讯qq|\bqq\b|钉钉|dingtalk|飞书|lark|microsoft teams|discord|telegram|zoom|腾讯会议|企业微信|wxwork/,
    summary: (name) => `${name} 是用于聊天、语音视频或在线会议的通信软件。`
  },
  {
    category: 'cloud-download', label: '下载与网盘', confidence: 0.97,
    pattern: /迅雷|thunder|百度网盘|baidunetdisk|阿里云盘|夸克网盘|onedrive|dropbox|115网盘|motrix|internet download manager|\bidm\b/,
    summary: (name) => `${name} 是用于下载文件、同步数据或管理云端文件的工具。`
  },
  {
    category: 'development', label: '开发工具', confidence: 0.97,
    pattern: /visual studio code|\bvscode\b|\bcode exe\b|visual studio|intellij idea|pycharm|webstorm|android studio|eclipse|netbeans|trae|\bcodex\b|github desktop|gitkraken|postman|docker desktop|微信开发者工具|anaconda|python|node js|jetbrains|cc switch/,
    summary: (name) => `${name} 是用于编程、调试、接口测试或管理开发环境的开发工具。`
  },
  {
    category: 'design', label: '设计创作工具', confidence: 0.97,
    pattern: /photoshop|illustrator|after effects|lightroom|blender|autocad|solidworks|figma|sketchbook|krita|gimp|canva/,
    summary: (name) => `${name} 是用于图片、动画、三维模型或视觉内容制作的设计工具。`
  },
  {
    category: 'security', label: '安全与清理工具', confidence: 0.98,
    pattern: /trashvoid|腾讯电脑管家|360安全卫士|火绒|huorong|ccleaner|malwarebytes|avast|kaspersky|卡巴斯基|电脑管家/,
    summary: (name) => `${name} 是用于电脑安全检查、系统维护或空间清理的工具。`
  },
  {
    category: 'archive', label: '压缩工具', confidence: 0.99,
    pattern: /7 zip|7zfm|winrar|bandizip|好压|2345好压|peazip/,
    summary: (name) => `${name} 是用于压缩、解压和管理压缩包的工具。`
  },
  {
    category: 'utility', label: '实用工具', confidence: 0.94,
    pattern: /everything|powertoys|notepad\+\+|rufus|ventoy|snipaste|ditto|spacesniffer|wiztree|treesize|geek uninstaller|revo uninstaller|obs studio|bandicam|向日葵|todesk|teamviewer|anydesk/,
    summary: (name) => `${name} 是用于完成特定电脑操作或提高使用效率的实用工具。`
  },
  {
    category: 'virtualization', label: '虚拟机工具', confidence: 0.98,
    pattern: /vmware|virtualbox|hyper v|parallels|夜神模拟器|雷电模拟器|蓝叠|bluestacks/,
    summary: (name) => `${name} 是用于运行虚拟机、模拟器或其他操作系统环境的工具。`
  },
  {
    category: 'system-component', label: '系统运行组件', confidence: 0.96,
    pattern: /microsoft visual c\+\+|redistributable|\.net runtime|\.net sdk|directx runtime|webview2 runtime|java runtime|openjdk|显卡驱动|graphics driver|nvidia driver|amd software chipset/,
    summary: (name) => `${name} 是供系统或其他软件调用的运行组件，通常不需要单独打开。`
  },
  {
    category: 'input-method', label: '输入法', confidence: 0.98,
    pattern: /搜狗输入法|百度输入法|讯飞输入法|qq输入法|小狼毫|rime|微软拼音/,
    summary: (name) => `${name} 是用于中文或多语言文字输入的输入法软件。`
  },
  {
    category: 'game', label: '游戏', confidence: 0.75,
    pattern: /\bgame\b|\bgame client\b|游戏客户端|游戏启动器/,
    summary: (name) => `${name} 是与电脑游戏运行或启动有关的软件。`
  },
  {
    category: 'utility', label: '实用工具', confidence: 0.68,
    pattern: /\btool\b|\butility\b|助手|管理器|转换器|查看器|编辑器/,
    summary: (name) => `${name} 是用于完成特定电脑操作的实用工具。`
  }
]

function describeSoftwarePurpose(input = {}) {
  const name = displayName(input)
  // Match the program's own identity before parent folders or a vendor name.
  const identity = [input.productName, input.name,
    path.win32.basename(input.executablePath || '', '.exe')].filter(Boolean)
  const specificRules = PURPOSE_RULES.filter(rule => rule.confidence >= 0.9)
  const genericRules = PURPOSE_RULES.filter(rule => rule.confidence < 0.9)
  let matched = specificRules.find(rule => identity.some(value => rule.pattern.test(normalizedText(value))))
  const target = String(input.executablePath || input.location || input.path || '')
  if (!matched && /[\\/]steamapps[\\/]common[\\/]|[\\/]gog games[\\/]/i.test(target)) {
    matched = PURPOSE_RULES.find(rule => rule.category === 'game')
  }
  if (!matched) matched = specificRules.find(rule => rule.pattern.test(normalizedText(input.fileDescription)))
  if (!matched) {
    const folders = target.split(/[\\/]/).filter(Boolean).slice(-3)
    // A platform directory must not turn its installed games or tools into the platform itself.
    matched = specificRules.find(rule => rule.category !== 'game-platform' &&
      folders.some(folder => rule.pattern.test(normalizedText(folder))))
  }
  if (!matched) matched = genericRules.find(rule => identity.some(value => rule.pattern.test(normalizedText(value))))
  if (matched) {
    const summary = matched.summary(name).replace(/([\u3400-\u9fff]) 是/u, '$1是')
    return {
      purposeCategory: matched.category,
      purposeLabel: matched.label,
      purposeSummary: summary,
      purposeConfidence: matched.confidence
    }
  }
  const subject = /[\u3400-\u9fff]$/u.test(name) ? name : `${name} `
  return {
    purposeCategory: 'software',
    purposeLabel: '软件',
    purposeSummary: `${subject}是已识别的软件，但仅凭本机名称和安装信息暂时无法准确判断具体用途。`,
    purposeConfidence: 0
  }
}

module.exports = { describeSoftwarePurpose }
