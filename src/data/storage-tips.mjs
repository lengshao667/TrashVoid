export const storageTipsCheckedAt = '2026-10-13'

export const storageTipGroups = [
  {
    title: '给 C 盘腾空间',
    items: [
      {
        id: 'windows-update-cleanup', order: 1, difficulty: '简单', effect: '清理完成后见效', title: '清理 Windows 更新留下的旧文件',
        summary: '更新后留下的旧文件可能很占地方。用 Windows 自带清理先看清大小，再决定删不删。',
        explanation: '“Windows 更新清理”删的是被新更新替换下来的旧文件，不是卸载已经装好的更新。“以前的 Windows 安装”是升级前的整个旧系统，一般放在 Windows.old；这两者不是一回事。',
        audience: '刚更新或升级完 Windows，C 盘紧张，电脑用着正常、也不打算退回旧版本。',
        steps: [
          '先确认更新已完成、电脑运行正常，再打开“设置 → 系统 → 存储 → 临时文件”，等它扫完。',
          '先取消其他选项，只勾选“Windows 更新清理”，再点“删除文件”。找不到这里时，开始菜单搜“磁盘清理”，选 C 盘，再点“清理系统文件”。',
          '如果还看到“以前的 Windows 安装”，先检查 Windows.old 里没有要保留的文件，确认不需要回到旧系统，再考虑勾选清理。'
        ],
        note: '删了就不能再用“回退”返回升级前的 Windows，也不能撤销这次清理。需要管理员权限。不要勾选“下载”和“回收站”，也不要手动删除 Windows.old、WinSxS、Installer 这些系统文件夹。能省多少以 Windows 显示为准；没有这些选项，说明可能已经清理过，不必强行删除。',
        tutorials: [
          { label: '微软：清理旧更新文件', url: 'https://learn.microsoft.com/zh-cn/windows-hardware/manufacture/desktop/clean-up-the-winsxs-folder?view=windows-11#disk-cleanup' },
          { label: '微软：删除旧系统与回退影响', url: 'https://support.microsoft.com/zh-cn/windows/deployment/install-upgrade/delete-your-previous-version-of-windows' }
        ]
      },
      {
        id: 'new-content', order: 5, difficulty: '简单', effect: '下次下载开始生效', title: '以后下载直接存 D 盘，少占 C 盘',
        summary: '把下载位置改到 D/E 盘，以后下的文件就不往 C 盘放了。',
        audience: '常下大文件、C 盘紧张，别的盘还有空位的人。',
        steps: [
          '先在 D/E 盘建一个“下载”文件夹，比如 D:\\下载。',
          '打开浏览器“设置 → 下载”，把保存位置改成这个文件夹。',
          '迅雷、网盘这类软件要到各自设置里改；下个小文件试试，确认它确实存到了新位置。'
        ],
        note: '这只改以后文件放哪，不是搬走旧文件。软件本身、临时文件和缓存也不会跟着搬。',
        tutorials: [
          { label: 'Google：Chrome 下载位置', url: 'https://support.google.com/chrome/answer/95759?hl=zh-Hans' },
          { label: '微软：Edge 下载位置', url: 'https://support.microsoft.com/en-gb/microsoft-edge/change-the-downloads-folder-location-in-microsoft-edge-4049e93b-0ef6-e44f-aca0-7d5f37a39294' }
        ]
      },
      {
        id: 'move-personal-folders', order: 3, difficulty: '一般', effect: '文件搬完后见效', title: '把桌面上的大文件连同文件夹搬到 D 盘',
        summary: '用 Windows 自带的“移动”换存放位置，桌面、文档、下载照常能用，只是不再占 C 盘。',
        audience: '桌面、文档或下载文件夹里堆了很多文件的人。',
        steps: [
          '先备份重要文件，在 D 盘建好目标文件夹，比如 D:\\桌面、D:\\文档、D:\\下载。',
          '按 Win+E 打开资源管理器，右键“桌面” → “属性” → “位置” → “移动”，选 D:\\桌面。',
          '按提示搬走已有文件。搬完打开几个确认能正常用，需要时再分别处理“文档”和“下载”。'
        ],
        note: '别把位置选成整个 D:\\，也别让桌面、文档、下载共用一个文件夹。用 OneDrive 备份的，先确认电脑和云端都留着文件；没看到“位置”选项就先停下，别乱改系统保存的设置（注册表）。',
        tutorials: [
          { label: '微软：文件夹位置改错时怎么办', url: 'https://learn.microsoft.com/zh-cn/troubleshoot/windows-client/shell-experience/change-personal-folder-location-fails#more-information' },
          { label: '微软：OneDrive 如何管理桌面备份', url: 'https://support.microsoft.com/zh-cn/onedrive/back-up-your-folders-with-onedrive' }
        ]
      },
      {
        id: 'wechat-move', order: 4, difficulty: '一般', effect: '旧文件搬走后见效', title: '把微信占用的空间挪出 C 盘',
        summary: '微信文件搬到 D 盘、确认能打开后，再处理 C 盘的旧副本，才算真腾出空间。',
        audience: '电脑版微信的数据还在 C 盘，聊天图片、视频、附件很多的人。',
        steps: [
          '先备份聊天记录和附件，再在电脑版微信里找“存储位置”或“文件管理”。不同版本菜单不一样，以实际界面为准。',
          '点“更改”，在 D/E 盘新建一个专门放微信文件的文件夹并选中，按微信提示搬移、重启或重新登录。搬移时不要强行关闭微信。',
          '搬完检查旧消息、图片、附件能不能打开。确认旧文件已经搬走，再看 C 盘还有没有旧副本；没确认前不要删。'
        ],
        note: '腾讯官方没有电脑版微信的移盘教程，下面的链接只是微信帮助入口。只改保存位置、没有搬移旧文件，就腾不出空间。不要直接剪切或覆盖聊天数据文件夹；找不到入口、或搬完记录不完整时，先保留原文件。',
        tutorials: [{ label: '腾讯：微信官方帮助（非移盘教程）', url: 'https://kf.qq.com/product/weixin.html', kind: 'help' }]
      },
      {
        id: 'restore-point-limit', order: 2, difficulty: '简单', effect: '旧备份减少后见效', title: '少留一些系统旧备份，给 C 盘腾空间',
        summary: '系统还原点也会占空间。先看占了多少，再决定要不要调小上限。',
        explanation: '“还原点”是 Windows 留下的系统恢复记录，出故障时可以退回以前的状态。它不是照片、聊天记录等个人文件的备份。管这些记录的功能叫“系统保护”。',
        audience: '已经开着“系统保护”，旧还原点确实占了不少空间的人。',
        steps: [
          '在开始菜单搜“创建还原点”，打开后选 C 盘，点“配置”。',
          '先看“当前使用量”。占得很少，或者系统保护没开，这招省不出多少空间。',
          '要减就调小“最大使用量”，再点“应用”。留的空间越少，能保存的旧记录也越少。'
        ],
        note: '上限调小会删掉旧还原点，之后不能再回到那些时间点。建议保留“系统保护”，只调上限。',
        tutorials: [{ label: '微软：配置系统保护', url: 'https://support.microsoft.com/zh-cn/windows/experience/backup-recovery/system-protection' }]
      },
      {
        id: 'merge-partitions', order: 6, difficulty: '进阶', effect: '满足条件才可加容量', title: '给 C 盘增加容量（合并分区）',
        summary: '同一块硬盘上，C 盘右边紧挨着一块没分给任何盘的容量，才能直接加给 C 盘。这是加容量，不是清文件。',
        explanation: 'C、D 盘可能只是同一块硬盘划出的不同区域，这些区域叫“分区”。“未分配”是还没划给任何盘的容量；菜单里的“扩展卷”就是给选中的盘增加容量。',
        example: '能加：[C 盘][未分配]。不能直接加：[C 盘][D 盘][未分配]。',
        audience: '在“磁盘管理”里，C 盘右边紧挨着黑色“未分配”块的人。',
        steps: [
          '先把重要文件备份到另一块硬盘或可靠的备份位置。',
          '需要管理员权限：右键开始按钮，打开“磁盘管理”。确认 C 盘和那块空白属于同一个“磁盘 0”或“磁盘 1”。',
          '确认 C 盘右边紧挨“未分配”后，右键 C 盘，选“扩展卷”，按向导做完。按钮是灰色时先看官方教程，别硬操作。'
        ],
        note: 'D 盘里的剩余空间仍属于 D 盘，不等于“未分配”。中间隔着 D 盘或“恢复分区”，就不能直接这样加。不要删分区或格式化来硬合并；两块实体硬盘也不能合成一个 C 盘。',
        tutorials: [{ label: '微软：给现有盘增加容量的条件和步骤', url: 'https://learn.microsoft.com/zh-cn/windows-server/storage/disk-management/extend-a-basic-volume' }]
      }
    ]
  }
]
