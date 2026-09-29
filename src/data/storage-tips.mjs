export const storageTipsCheckedAt = '2026-09-29'

export const storageTipGroups = [
  {
    title: '日常容易忽略',
    items: [
      {
        id: 'new-content', title: '把以后的新内容存到别的盘',
        summary: '减少 C 盘继续变满，比清完再堆进去更省事。',
        audience: '其他磁盘还有空间，想调整默认保存位置的人。',
        action: '进入“设置 → 系统 → 存储 → 高级存储设置 → 保存新内容的位置”，为新应用、文档、音乐、图片和视频选择目标磁盘。',
        note: '已有文件不会自动搬走，已安装的程序也不会跟着移动；软件自己的下载和缓存位置仍可能在原处。',
        tutorials: [{ label: '微软：存储设置', url: 'https://support.microsoft.com/zh-cn/windows/experience/storage-filemanagement/storage-settings-in-windows' }]
      },
      {
        id: 'move-personal-folders', title: '桌面、文档、下载搬到别的盘',
        summary: '这三个文件夹默认都在 C 盘，也是最容易堆积的地方。',
        audience: '想把个人文件放到数据盘、又不想每次手动另存的人。',
        action: '在文件资源管理器中右键“桌面”→ 属性 → 位置 → 移动，选一个专用文件夹（例如 D:\\UserData\\Desktop）；文档、下载、图片同样操作一遍。',
        note: '目标要选专门的空文件夹，不要直接选磁盘根目录，也不要放进另一个个人文件夹里。改错了可在同一个“位置”页点“还原默认值”改回。浏览器另有自己的下载位置设置，需要单独确认。',
        tutorials: [{ label: '微软：释放驱动器空间', url: 'https://support.microsoft.com/zh-cn/windows/free-up-drive-space-in-windows-85529ccb-c365-490d-b548-831022bc9b32' }]
      },
      {
        id: 'wechat-move', title: '微信聊天记录整体搬到别的盘',
        summary: '它常是 C 盘最大的单一占用，换个位置就能腾出很多。',
        audience: '用电脑版微信，且文件还留在默认位置的人。',
        action: '在微信左下角“更多 → 设置 → 文件管理”点“更改”，选一个专用文件夹（例如 D:\\WeChatData），等它自行迁移并重启。QQ 可在“设置 → 文件管理”里同样操作。',
        note: '默认目录是“文档”下的 xwechat_files（微信 4.0 起；旧版为 WeChat Files）。不要自己在资源管理器里剪切整个文件夹，微信会找不到旧记录；腾讯客服说明需退出微信后操作，并建议用复制而不是剪切。迁移期间占用会先变大再回落，不要中断。',
        tutorials: [{ label: '腾讯客服：微信聊天记录迁移', url: 'https://kf.qq.com/faq/190425ZFBzqa190425ZNNzQv.html' }]
      },
      {
        id: 'restore-point-limit', title: '限制系统还原点占用空间',
        summary: '开着系统保护时，还原点可能悄悄占掉一大块空间。',
        audience: 'C 盘空间不明原因减少，且不需要保留很多历史还原点的人。',
        action: '在开始菜单搜索“创建还原点”，打开“系统保护”选项卡 → 选中 C 盘 → 配置，用滑块设置系统保护可用的最大磁盘空间。',
        note: '建议保留系统保护而不是关闭，关掉后就没有还原点可用。调小上限后最旧的还原点会被自动删除，对应时间点的状态也就无法回滚。',
        tutorials: [{ label: '微软：配置系统保护', url: 'https://support.microsoft.com/zh-cn/windows/experience/backup-recovery/system-protection' }]
      }
    ]
  }
]
