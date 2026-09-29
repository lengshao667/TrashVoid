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
        what: '系统用来存放多个程序文件的受保护目录，它本身不算一个软件。',
        result: '不要直接删除；需要移除其中的软件时请在应用管理中启动卸载程序。'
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
    name: '软件',
    sizeGb: 0.23,
    count: 5,
    tone: 'caution',
    note: '桌面快捷方式对应的软件，以及下载后需手动打开的图形界面程序。',
    files: [
      {
        id: 'app-steam',
        name: 'Steam',
        path: 'D:\\Steam\\Steam.exe',
        sizeGb: 0.01,
        modified: '2026-08-18',
        type: 'app',
        softwareSource: 'desktop-shortcut',
        softwareSourceLabel: '桌面快捷方式',
        what: '桌面上有快捷方式、可以直接打开并使用的软件。',
        result: '需要移除时请在应用管理中启动卸载程序。'
      },
      {
        id: 'app-wechat',
        name: '微信',
        path: 'C:\\Program Files\\Tencent\\Weixin\\Weixin.exe',
        sizeGb: 0.01,
        modified: '2026-08-20',
        type: 'app',
        softwareSource: 'desktop-shortcut',
        softwareSourceLabel: '桌面快捷方式',
        what: '桌面上有快捷方式、可以直接打开并使用的软件。',
        result: '需要移除时请在应用管理中启动卸载程序。'
      },
      {
        id: 'app-qq',
        name: 'QQ',
        path: 'C:\\Program Files\\Tencent\\QQ\\QQ.exe',
        sizeGb: 0.01,
        modified: '2026-08-19',
        type: 'app',
        softwareSource: 'desktop-shortcut',
        softwareSourceLabel: '桌面快捷方式',
        what: '桌面上有快捷方式、可以直接打开并使用的软件。',
        result: '需要移除时请在应用管理中启动卸载程序。'
      },
      {
        id: 'app-edge',
        name: 'Edge 浏览器',
        path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        sizeGb: 0.01,
        modified: '2026-08-21',
        type: 'app',
        softwareSource: 'desktop-shortcut',
        softwareSourceLabel: '桌面快捷方式',
        what: '桌面上有快捷方式、可以直接打开并使用的软件。',
        result: '需要移除时请在应用管理中启动卸载程序。'
      },
      {
        id: 'app-portable',
        name: '便携工具',
        path: 'D:\\Download\\便携工具.exe',
        sizeGb: 0.19,
        modified: '2026-07-30',
        type: 'app',
        softwareSource: 'downloaded-portable',
        softwareSourceLabel: '下载的便携程序',
        what: '下载目录中需要手动双击打开、具有图形功能界面的程序。',
        result: '确认不用后可以移除，但先检查同目录是否有配置或数据。'
      }
    ]
  },
  {
    key: 'files',
    name: '文件夹',
    sizeGb: 108.2,
    count: 4531,
    tone: 'info',
    note: '下载、文档、图片、视频等用户文件夹。',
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
    name: '临时文件',
    sizeGb: 12.4,
    count: 3820,
    tone: 'safe',
    note: '缓存、日志及软件运行留下的临时内容。',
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
        type: 'cache',
        risk: 'safe',
        what: '软件干活时随手留下的边角料。',
        result: '不痛不痒，下次用到会重新生成。'
      }
    ]
  },
  {
    key: 'caution',
    title: '看清楚再删',
    summary: '可能有用，先想一下',
    expanded: false,
    items: []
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
        what: '存放多个程序文件的受保护目录，它本身不算一个软件。',
        result: '不要直接删除；需要移除其中的软件时请在应用管理中启动卸载程序。'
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
