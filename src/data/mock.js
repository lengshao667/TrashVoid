export const drives = [
  { letter: 'C:', label: '系统盘', totalGb: 512, freeGb: 86, usedGb: 426 },
  { letter: 'D:', label: '资料盘', totalGb: 1024, freeGb: 618, usedGb: 406 },
  { letter: 'E:', label: '备份盘', totalGb: 512, freeGb: 423, usedGb: 89 }
]

export const categories = [
  {
    key: 'system',
    name: '系统',
    sizeGb: 34.6,
    count: 12840,
    tone: 'danger',
    note: '电脑运行的地基，先认识，不动手。',
    files: [
      {
        id: 'sys-system32',
        name: 'System32 系统核心',
        path: 'C:\\Windows\\System32',
        sizeGb: 26.8,
        modified: '系统自带',
        type: 'folder',
        what: '电脑的心脏零件库。',
        result: '删了电脑可能罢工，所以只能看不能动。'
      },
      {
        id: 'sys-winsxs',
        name: 'WinSxS 组件仓库',
        path: 'C:\\Windows\\WinSxS',
        sizeGb: 9.4,
        modified: '系统自带',
        type: 'folder',
        what: '系统升级和修复时用的组件存档。',
        result: '系统正常运行靠它，不能手动删。'
      },
      {
        id: 'sys-programfiles',
        name: 'Program Files 程序目录',
        path: 'C:\\Program Files',
        sizeGb: 14.2,
        modified: '持续更新',
        type: 'folder',
        what: '已安装软件的正式住处。',
        result: '想清它请去卸载软件，别直接删文件夹。'
      },
      {
        id: 'sys-pagefile',
        name: 'pagefile.sys 虚拟内存',
        path: 'C:\\pagefile.sys',
        sizeGb: 8.0,
        modified: '系统自动管理',
        type: 'system',
        what: '系统用来临时放内存数据的大文件。',
        result: '删除可能导致系统不稳定，请勿手动删。'
      },
      {
        id: 'sys-hiberfil',
        name: 'hiberfil.sys 休眠存档',
        path: 'C:\\hiberfil.sys',
        sizeGb: 6.2,
        modified: '系统自动管理',
        type: 'system',
        what: '休眠时把内存内容存下来的文件。',
        result: '想在设置里关休眠可以，不能直接删。'
      }
    ]
  },
  {
    key: 'apps',
    name: '应用',
    sizeGb: 126.8,
    count: 342,
    tone: 'caution',
    note: '已安装软件和它们的家当。',
    files: [
      {
        id: 'app-steam',
        name: 'Steam',
        path: 'C:\\Program Files (x86)\\Steam',
        sizeGb: 42.6,
        modified: '2026-08-18',
        type: 'app',
        what: '游戏平台和它下载的游戏。',
        result: '卸载会连游戏一起清掉，先想清楚。'
      },
      {
        id: 'app-wechat',
        name: '微信',
        path: 'C:\\Program Files\\WeChat',
        sizeGb: 6.8,
        modified: '2026-08-20',
        type: 'app',
        what: '聊天软件本体。',
        result: '卸载后聊天记录会保留在数据目录，但软件要重装。'
      },
      {
        id: 'app-qq',
        name: 'QQ',
        path: 'C:\\Program Files\\Tencent\\QQ',
        sizeGb: 4.2,
        modified: '2026-08-19',
        type: 'app',
        what: '聊天软件本体。',
        result: '卸载前记得备份聊天文件。'
      },
      {
        id: 'app-edge',
        name: 'Edge 浏览器',
        path: 'C:\\Program Files (x86)\\Microsoft\\Edge',
        sizeGb: 1.9,
        modified: '2026-08-21',
        type: 'app',
        what: '系统自带的浏览器。',
        result: '卸载可能影响系统更新，通常不建议。'
      },
      {
        id: 'app-cloudmusic',
        name: '网易云音乐',
        path: 'C:\\Program Files\\CloudMusic',
        sizeGb: 1.4,
        modified: '2026-07-30',
        type: 'app',
        what: '音乐软件本体。',
        result: '卸载后本地下载的歌可能一起没，先导出歌单。'
      }
    ]
  },
  {
    key: 'files',
    name: '我的文件',
    sizeGb: 108.2,
    count: 4531,
    tone: 'info',
    note: '下载、文档、图片和视频。',
    files: [
      {
        id: 'file-downloads',
        name: '下载文件夹',
        path: 'C:\\Users\\你\\Downloads',
        sizeGb: 4.2,
        modified: '2026-08-20',
        type: 'folder',
        what: '浏览器和软件默认存下载文件的地方。',
        result: '删掉后需要时得重新下载，先翻一眼。'
      },
      {
        id: 'file-videos',
        name: '视频文件',
        path: 'C:\\Users\\你\\Videos',
        sizeGb: 12.4,
        modified: '2026-07-12',
        type: 'media',
        what: '自己保存的电影、录像和素材。',
        result: '删了就没有了，记得先确认是不是备份过。'
      },
      {
        id: 'file-pictures',
        name: '图片文件',
        path: 'C:\\Users\\你\\Pictures',
        sizeGb: 3.8,
        modified: '2026-08-02',
        type: 'media',
        what: '照片、截图和表情包。',
        result: '删前建议先看一眼，珍贵的照片先备份。'
      },
      {
        id: 'file-documents',
        name: '文档',
        path: 'C:\\Users\\你\\Documents',
        sizeGb: 0.9,
        modified: '2026-08-15',
        type: 'doc',
        what: 'Word、Excel、PDF 等资料。',
        result: '工作学习资料，删除前务必确认。'
      },
      {
        id: 'file-duplicates',
        name: '重复文件',
        path: '全盘扫描',
        sizeGb: 2.9,
        modified: '2026-08-21',
        type: 'doc',
        what: '内容一模一样、只是存了好几份的文件。',
        result: '每份都保留会浪费空间，确认后只留一份。'
      }
    ]
  },
  {
    key: 'junk',
    name: '临时垃圾',
    sizeGb: 12.4,
    count: 3820,
    tone: 'safe',
    note: '软件用完随手留下的边角料。',
    files: [
      {
        id: 'junk-temp',
        name: '系统临时文件',
        path: 'C:\\Windows\\Temp',
        sizeGb: 2.4,
        modified: '2026-08-21',
        type: 'cache',
        what: '软件干活时随手留下的边角料。',
        result: '不痛不痒，下次用到会重新生成。'
      },
      {
        id: 'junk-recycle',
        name: '回收站',
        path: '回收站',
        sizeGb: 1.8,
        modified: '2026-08-20',
        type: 'cache',
        what: '删除文件的后悔药仓库。',
        result: '清空后后悔药失效，无法找回。'
      },
      {
        id: 'junk-chrome',
        name: 'Chrome 缓存',
        path: '...\\Chrome\\Cache',
        sizeGb: 0.86,
        modified: '2026-08-21',
        type: 'cache',
        what: '浏览器给网页存的临时副本。',
        result: '网页加载会慢一点点，刷新后重新缓存。'
      },
      {
        id: 'junk-wechat',
        name: '微信缓存',
        path: '...\\WeChat\\FileStorage',
        sizeGb: 1.2,
        modified: '2026-08-21',
        type: 'cache',
        what: '微信聊天里图片视频的本地存档。',
        result: '聊天记录还在，旧图片视频可能打不开，可重新下载。'
      },
      {
        id: 'junk-update',
        name: 'Windows 更新缓存',
        path: 'C:\\Windows\\SoftwareDistribution',
        sizeGb: 3.1,
        modified: '2026-08-19',
        type: 'cache',
        what: '系统更新下载的临时文件。',
        result: '删掉后下次更新可能重新下载，不影响已装更新。'
      }
    ]
  }
]

export const cleanupGroups = [
  {
    key: 'safe',
    title: '放心删',
    summary: '规则明确，低风险',
    expanded: true,
    items: [
      {
        id: 'temp',
        name: '系统临时文件',
        path: 'C:\\Windows\\Temp',
        sizeGb: 2.4,
        what: '软件干活时随手留下的边角料。',
        result: '不痛不痒，下次用到会重新生成。'
      },
      {
        id: 'recycle',
        name: '回收站',
        path: '回收站',
        sizeGb: 1.8,
        what: '删除文件的后悔药仓库。',
        result: '清空后后悔药失效，无法找回。'
      },
      {
        id: 'chrome',
        name: 'Chrome 缓存',
        path: '...\\Chrome\\Cache',
        sizeGb: 0.86,
        what: '浏览器给网页存的临时副本。',
        result: '网页加载会慢一点点，刷新后重新缓存。'
      },
      {
        id: 'wechat',
        name: '微信缓存',
        path: '...\\WeChat\\FileStorage',
        sizeGb: 1.2,
        what: '微信聊天里图片视频的本地存档。',
        result: '聊天记录还在，旧图片视频可能打不开，可重新下载。'
      },
      {
        id: 'qq',
        name: 'QQ 缓存',
        path: '...\\Tencent\\QQ',
        sizeGb: 0.64,
        what: 'QQ 消息和头像的本地缓存。',
        result: '聊天记录还在，旧头像图片可能重新加载。'
      }
    ]
  },
  {
    key: 'caution',
    title: '看清楚再删',
    summary: '可能有用，先想一下',
    expanded: false,
    items: [
      {
        id: 'downloads',
        name: '下载文件夹旧文件',
        path: 'C:\\Users\\你\\Downloads',
        sizeGb: 4.2,
        what: '以前下载过、很久没动的文件。',
        result: '删掉后需要时得重新下载，请先翻一眼。'
      },
      {
        id: 'installers',
        name: '旧安装包',
        path: 'C:\\Users\\你\\Downloads\\setup*.exe',
        sizeGb: 1.6,
        what: '软件装完就没用的安装程序。',
        result: '以后重装软件需要重新下载。'
      },
      {
        id: 'duplicates',
        name: '重复文件',
        path: '全盘扫描',
        sizeGb: 2.9,
        what: '内容一模一样、只是存了好几份的文件。',
        result: '每份都保留会浪费空间，确认后只留一份。'
      },
      {
        id: 'update-cache',
        name: 'Windows 更新缓存',
        path: 'C:\\Windows\\SoftwareDistribution',
        sizeGb: 3.1,
        what: '系统更新下载的临时文件。',
        result: '删掉后下次更新可能重新下载，不影响已装更新。'
      }
    ]
  },
  {
    key: 'forbidden',
    title: '绝对不能删',
    summary: '认识一下，但只能看不能动',
    expanded: true,
    items: [
      {
        id: 'system32',
        name: 'Windows\\System32',
        path: 'C:\\Windows\\System32',
        sizeGb: 26.8,
        what: '电脑的心脏零件库。',
        result: '删了电脑可能罢工，所以只能看不能动。'
      },
      {
        id: 'winsxs',
        name: 'Windows\\WinSxS',
        path: 'C:\\Windows\\WinSxS',
        sizeGb: 9.4,
        what: '系统组件仓库。',
        result: '系统正常运行靠它，不能手动删。'
      },
      {
        id: 'programfiles',
        name: 'Program Files',
        path: 'C:\\Program Files',
        sizeGb: 14.2,
        what: '已安装软件的正式住处。',
        result: '想清它请去卸载软件，别直接删文件夹。'
      },
      {
        id: 'pagefile',
        name: 'pagefile.sys',
        path: 'C:\\pagefile.sys',
        sizeGb: 8.0,
        what: '系统用来临时放内存数据的大文件。',
        result: '删除可能导致系统不稳定，请勿手动删。'
      }
    ]
  }
]