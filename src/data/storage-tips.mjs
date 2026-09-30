export const storageTipsCheckedAt = '2026-09-30'

export const storageTipGroups = [
  {
    title: '给 C 盘腾空间',
    items: [
      {
        id: 'new-content', order: 4, difficulty: '简单', effect: '以后下载生效', title: '把以后下载的文件存到其他盘',
        summary: '让以后下载的文件直接存到 D/E 盘，不再占用 C 盘空间。',
        audience: '经常下载大文件，C 盘空间紧张，其他盘还有空位的人。',
        action: '打开浏览器“设置 → 下载（或下载内容）”，更改保存位置，选择 D/E 盘的专用文件夹。迅雷、网盘等下载软件也要在各自设置中调整下载位置。',
        note: '只影响以后下载的文件，已有文件不会自动搬走；软件安装位置和缓存位置仍要单独调整。',
        tutorials: [
          { label: 'Chrome 官方：更改下载位置', url: 'https://support.google.com/chrome/answer/95759?hl=zh-Hans' },
          { label: '微软：Edge 下载位置', url: 'https://support.microsoft.com/en-gb/microsoft-edge/change-the-downloads-folder-location-in-microsoft-edge-4049e93b-0ef6-e44f-aca0-7d5f37a39294' }
        ]
      },
      {
        id: 'move-personal-folders', order: 2, difficulty: '一般', effect: '文件搬完后见效', title: '把桌面、文档、下载搬到其他盘',
        summary: '把这些文件夹里的文件从 C 盘搬走，腾出它们原来占用的空间。',
        audience: '桌面、文档或下载文件夹里存了很多文件的人。',
        action: '在文件资源管理器中右键“桌面”→ 属性 → 位置 → 移动，选择其他盘的专用文件夹，再按提示移动已有文件。“文档”“下载”也可以这样操作。',
        note: '每个目录要用独立的目标文件夹，别选磁盘根目录，也别把几个个人目录合到一起。浏览器若单独设置过下载目录，也要同步调整。',
        tutorials: [{ label: '微软：个人文件夹移动', url: 'https://learn.microsoft.com/zh-cn/troubleshoot/windows-client/shell-experience/change-personal-folder-location-fails#more-information' }]
      },
      {
        id: 'wechat-move', order: 3, difficulty: '一般', effect: '迁移完成后见效', title: '把微信聊天文件搬到其他盘',
        summary: '把 C 盘里的微信聊天记录、图片和附件迁走，给 C 盘腾出空间。',
        audience: '电脑版微信的数据还在 C 盘，聊天图片、视频和附件很多的人。',
        action: '打开电脑版微信的设置，找到文件保存位置并点“更改”，选 D/E 盘的专用文件夹，按当前版本提示迁移或重启。已有文件未自动迁移时，再按官方教程处理。',
        note: '先备份重要记录。需要手动处理旧文件时，退出微信后复制，确认新位置能正常读取后再清理旧副本，别直接剪切。',
        tutorials: [{ label: '腾讯客服：微信聊天记录迁移', url: 'https://kf.qq.com/faq/190425ZFBzqa190425ZNNzQv.html' }]
      },
      {
        id: 'restore-point-limit', order: 1, difficulty: '简单', effect: '旧还原点清理后见效', title: '给系统还原点设个空间上限',
        summary: '限制旧还原点能占多少空间，避免 C 盘被越占越满。',
        audience: '已经开启系统保护，但不需要保存很多旧还原点的人。',
        action: '在开始菜单搜索“创建还原点”，打开后选中 C 盘 → 配置，用“最大使用量”滑块调整上限，再点“应用”。',
        note: '调小上限可能清掉旧还原点，之后就不能恢复到那些时间点。尽量保留系统保护，只调整占用上限。',
        tutorials: [{ label: '微软：配置系统保护', url: 'https://support.microsoft.com/zh-cn/windows/experience/backup-recovery/system-protection' }]
      },
      {
        id: 'merge-partitions', order: 5, difficulty: '进阶', effect: '条件满足后扩容', title: '合并分区，让 C 盘变大',
        summary: '把同一块硬盘上紧挨着 C 盘的未分配空间加给 C 盘，让 C 盘可用容量变大。',
        audience: 'C 盘后面正好有未分配空间，并且愿意先备份重要文件的人。',
        action: '右键开始按钮 → 磁盘管理。确认 C 盘右侧紧挨着同一块硬盘上的“未分配”空间后，右键 C 盘 → 扩展卷，按向导操作。',
        note: '先备份重要文件。D 盘剩余空间不能直接并入 C 盘；如果中间隔着 D 盘或恢复分区，“扩展卷”会不可用。不要直接删除有文件的分区。这个操作是扩容，不会清理文件。',
        tutorials: [{ label: '微软：扩展磁盘卷', url: 'https://learn.microsoft.com/zh-cn/windows-server/storage/disk-management/extend-a-basic-volume' }]
      }
    ]
  }
]
