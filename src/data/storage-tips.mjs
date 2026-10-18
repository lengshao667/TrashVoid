export const storageTipsCheckedAt = '2026-10-13'

export const storageTipGroups = [
  {
    title: '给 C 盘腾空间',
    items: [
      {
        id: 'windows-update-cleanup', order: 1, difficulty: '简单', effect: '清理完成后见效', title: '清理 Windows 更新留下的旧文件',
        summary: '更新后的旧文件有时占用不少空间。用 Windows 自带清理查看大小，确认不再需要后再删，不用等系统自动处理。',
        explanation: '“Windows 更新清理”处理被新更新替换的旧文件，不是卸载当前更新。“以前的 Windows 安装”是升级前的旧系统，通常保存在 Windows.old 中；这两项不是一回事。',
        audience: 'Windows 更新或升级后，系统盘空间紧张，电脑已正常运行、不需要回退的人。',
        steps: [
          '先确认更新已完成、电脑运行正常，再打开“设置 → 系统 → 存储 → 临时文件”，等待列出可清理内容。系统盘通常是 C 盘。',
          '看“Windows 更新清理”占多少空间，取消其他选项，只勾选它，再点“删除文件”。找不到入口时，在开始菜单搜索“磁盘清理”，选系统盘，再点“清理系统文件”。',
          '若还有“以前的 Windows 安装”或“以前版本的 Windows”，先检查 Windows.old 中有无要保留的文件；确认不需要回到旧系统，再考虑勾选清理。'
        ],
        note: '删除旧系统后，不能再用“回退”返回升级前的 Windows，也不能撤销这次清理。需要管理员权限；清理时耐心等待。不要勾选“下载”或“回收站”，也不要手动删除 Windows.old、WinSxS 或 Installer 系统文件夹。能省多少以 Windows 显示为准；没有这些选项时可能已自动清理，不必强行删除。',
        tutorials: [
          { label: '微软：清理旧更新文件', url: 'https://learn.microsoft.com/zh-cn/windows-hardware/manufacture/desktop/clean-up-the-winsxs-folder?view=windows-11#disk-cleanup' },
          { label: '微软：删除旧系统与回退影响', url: 'https://support.microsoft.com/zh-cn/windows/deployment/install-upgrade/delete-your-previous-version-of-windows' }
        ]
      },
      {
        id: 'new-content', order: 5, difficulty: '简单', effect: '下次下载开始生效', title: '以后下载直接存 D 盘，少占 C 盘',
        summary: '把下载保存位置改到 D/E 盘。新下载不再先放进 C 盘，但不会自动腾出已有文件占用的空间。',
        audience: '经常下载大文件，C 盘空间紧张，其他盘还有空位的人。',
        steps: [
          '先在 D/E 盘建一个“下载”文件夹，例如 D:\\下载。',
          '打开浏览器“设置 → 下载”，找到保存位置，点“更改”并选刚建的文件夹。',
          '迅雷、网盘等软件要在各自设置中改下载位置；试下载一个小文件，确认它确实存到了新位置。'
        ],
        note: '这是改以后文件放在哪，不是搬走旧文件。软件本身、临时文件和缓存也不会跟着搬。',
        tutorials: [
          { label: 'Google：Chrome 下载位置', url: 'https://support.google.com/chrome/answer/95759?hl=zh-Hans' },
          { label: '微软：Edge 下载位置', url: 'https://support.microsoft.com/en-gb/microsoft-edge/change-the-downloads-folder-location-in-microsoft-edge-4049e93b-0ef6-e44f-aca0-7d5f37a39294' }
        ]
      },
      {
        id: 'move-personal-folders', order: 3, difficulty: '一般', effect: '文件搬完后见效', title: '把桌面上的大文件连同文件夹搬到 D 盘',
        summary: '用 Windows 的“移动”改存放位置，桌面、文档和下载仍照常使用，但文件不再挤在 C 盘。',
        audience: '桌面、文档或下载文件夹里存了很多文件的人。',
        steps: [
          '先备份重要文件，再建不同的目标文件夹，例如 D:\\桌面、D:\\文档、D:\\下载。',
          '打开文件资源管理器（Win+E），找到当前“桌面”文件夹，右键“属性 → 位置 → 移动”，选择 D:\\桌面。',
          '按提示搬走已有文件；需要时再分别处理“文档”和“下载”，确认原来的文件能正常打开。'
        ],
        note: '不要直接选整个 D:\\，也别让桌面、文档、下载共用一个文件夹。若文件由 OneDrive 云盘备份，先确认电脑和云端文件都保留，再按微软说明处理；没看到“位置”选项就先停下，别乱改系统保存的设置记录（注册表）。',
        tutorials: [
          { label: '微软：文件夹位置改错时怎么办', url: 'https://learn.microsoft.com/zh-cn/troubleshoot/windows-client/shell-experience/change-personal-folder-location-fails#more-information' },
          { label: '微软：OneDrive 如何管理桌面备份', url: 'https://support.microsoft.com/zh-cn/onedrive/back-up-your-folders-with-onedrive' }
        ]
      },
      {
        id: 'wechat-move', order: 4, difficulty: '一般', effect: '旧文件搬走后见效', title: '把微信占用的空间挪出 C 盘',
        summary: '微信文件存到了 D 盘、确认能用后再处理 C 盘旧副本，才能腾出原来那部分空间。只改位置不一定会搬走旧记录。',
        audience: '电脑版微信的数据还在 C 盘，聊天图片、视频和附件很多的人。',
        steps: [
          '先备份重要聊天记录和附件，再在电脑版微信设置中找“存储位置”或“文件管理”。不同版本菜单可能不同，以实际界面为准。',
          '点“更改”，在 D/E 盘新建一个专门存微信文件的文件夹并选中它，按微信提示搬移文件、重启或重新登录。搬移时不要强行关闭微信。',
          '完成后检查旧消息、图片和附件能否打开。确认旧文件已搬到新位置后，再检查 C 盘是否还有旧副本；没确认前不要删。'
        ],
        note: '暂未找到直接讲电脑版微信移盘的腾讯官方教程；下面提供微信官方帮助入口，不是移盘教程。以上是操作提示，请按微信实际界面确认；若只改保存位置、没有搬移旧文件，就不能腾出旧文件占用的空间。不要直接剪切或覆盖聊天数据文件夹；没找到入口或搬完记录不完整时，先保留原文件。',
        tutorials: [{ label: '腾讯：微信官方帮助（非移盘教程）', url: 'https://kf.qq.com/product/weixin.html', kind: 'help' }]
      },
      {
        id: 'restore-point-limit', order: 2, difficulty: '简单', effect: '旧备份减少后见效', title: '少留一些系统旧备份，给 C 盘腾空间',
        summary: '限制 Windows 保存的系统旧备份占用。它现在占得多才可能省空间，不是调完就一定多出几个 GB。',
        explanation: '“还原点”是 Windows 留下的系统恢复记录，出故障时可退回以前的状态；不是照片、聊天记录等个人文件的备份。“系统保护”就是管理这些记录的功能。',
        audience: '已经开启“系统保护”，旧还原点确实占用了较多空间的人。',
        steps: [
          '在开始菜单搜索“创建还原点”，打开后选 C 盘，点“配置”。',
          '先看“当前使用量”。占得很少或系统保护未开启时，这招不能帮你明显省空间。',
          '需要减少占用时，把“最大使用量”调小，再点“应用”。给它留的空间越少，能保留的旧恢复记录也越少。'
        ],
        note: '调小上限可能删除旧还原点，之后就不能再回到那些时间点。建议保留“系统保护”，只调占用上限；不要把它当成个人文件备份来清理。',
        tutorials: [{ label: '微软：配置系统保护', url: 'https://support.microsoft.com/zh-cn/windows/experience/backup-recovery/system-protection' }]
      },
      {
        id: 'merge-partitions', order: 6, difficulty: '进阶', effect: '满足条件才可加容量', title: '给 C 盘增加容量（合并分区）',
        summary: '同一块硬盘上，C 盘右边紧挨一段还没划给任何盘的容量时，才可以把它加给 C 盘。这是增加容量，不是清理文件。',
        explanation: 'C、D 盘可能是同一块硬盘划出的不同区域，这些区域叫“分区”。“未分配”是还没划给任何盘的容量；菜单里的“扩展卷”就是给选中的盘增加容量。',
        example: '能加：[C 盘][未分配]。不能直接加：[C 盘][D 盘][未分配]。',
        audience: '在“磁盘管理”同一行里，C 盘右边紧挨黑色“未分配”区块的人。',
        steps: [
          '先把重要文件备份到另一块硬盘或可靠备份位置。',
          '需要管理员权限：右键开始按钮，打开“磁盘管理”。看下面的图，确认 C 盘和空白区块属于同一个“磁盘 0”或“磁盘 1”。',
          '确认 C 盘右侧紧挨“未分配”区块后，右键 C 盘，选“扩展卷”（增加这个盘的容量），按向导完成。按钮灰色时先看官方教程，不要硬操作。'
        ],
        note: 'D 盘内的剩余空间还属于 D 盘，不等于“未分配”。中间隔着 D 盘或“恢复分区”（存放系统修复工具的区域），就不能直接这样加。不要删分区或格式化（会清空里面的文件）来硬合并；两块实体硬盘也不能按此方法合成 C 盘。',
        tutorials: [{ label: '微软：给现有盘增加容量的条件和步骤', url: 'https://learn.microsoft.com/zh-cn/windows-server/storage/disk-management/extend-a-basic-volume' }]
      }
    ]
  }
]
