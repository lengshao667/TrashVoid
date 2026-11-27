export const storageTipsCheckedAt = '2026-11-27'

export const storageTipGroups = [
  {
    id: 'windows',
    title: 'Windows 系统',
    subtitle: '旧更新、休眠与传递优化、默认保存盘与云盘释空',
    items: [
      {
        id: 'windows-update-cleanup',
        order: 1,
        difficulty: '简单',
        effect: '清理完成后见效',
        title: '清理 Windows 更新留下的旧文件',
        summary: '用 Windows 自带的清理功能看看旧更新占了多少空间。',
        explanation: '「Windows 更新清理」删的是旧更新文件。「以前的 Windows 安装」是升级前的整套系统。',
        audience: '刚更新或升级完 Windows，C 盘紧张，电脑用着正常、也不打算退回旧版本。',
        steps: [
          '确认更新已完成、电脑运行正常，再打开「设置 → 系统 → 存储 → 临时文件」。',
          '取消其他选项，只勾选「Windows 更新清理」，再点「删除文件」。也可搜索「磁盘清理」，选 C 盘后点「清理系统文件」。',
          '如果还看到“以前的 Windows 安装”，先检查 Windows.old 里没有要保留的文件，确认不需要回到旧系统，再考虑勾选清理。'
        ],
        note: '要保留系统回退，就别删「以前的 Windows 安装」。别勾选「下载」和「回收站」，也别手删 Windows.old、WinSxS 或 Installer。',
        tutorials: [
          { label: '微软：清理旧更新文件', url: 'https://learn.microsoft.com/zh-cn/windows-hardware/manufacture/desktop/clean-up-the-winsxs-folder?view=windows-11#disk-cleanup' },
          { label: '微软：删除旧系统与回退影响', url: 'https://support.microsoft.com/zh-cn/windows/deployment/install-upgrade/delete-your-previous-version-of-windows' }
        ]
      },
      {
        id: 'restore-point-limit',
        order: 2,
        difficulty: '简单',
        effect: '旧备份减少后见效',
        title: '少留一些系统旧备份，给 C 盘腾空间',
        summary: '系统还原点也会占空间。先看占了多少，再决定要不要调小上限。',
        explanation: '还原点能把出问题的 Windows 拉回以前的状态，照片和聊天记录要另外备份。',
        audience: '已开启「系统保护」，还原点占用较多。',
        steps: [
          '在开始菜单搜「创建还原点」，打开后按「C 盘 → 配置」进入。',
          '查看「当前使用量」，占得少就不用调。',
          '调小「最大使用量」后点「应用」。上限越小，能留的旧还原点越少。'
        ],
        note: '上限调小后，旧还原点可能会被删。保留系统保护，只调上限就行。',
        tutorials: [{ label: '微软：配置系统保护', url: 'https://support.microsoft.com/zh-cn/windows/experience/backup-recovery/system-protection' }]
      },
      {
        id: 'move-personal-folders',
        order: 3,
        difficulty: '一般',
        effect: '文件搬完后见效',
        title: '把桌面上的大文件连同文件夹搬到 D 盘',
        summary: '用 Windows 自带的“移动”换存放位置，桌面、文档、下载照常能用，只是不再占 C 盘。',
        audience: '桌面、文档或下载文件夹里堆了很多文件的人。',
        steps: [
          '先备份重要文件，在 D 盘建好目标文件夹，比如 D:\\桌面、D:\\文档、D:\\下载。',
          '按 Win+E 打开资源管理器，右键“桌面” → “属性” → “位置” → “移动”，选 D:\\桌面。',
          '按提示搬走已有文件。搬完打开几个文件确认能用，再按需搬「文档」和「下载」。'
        ],
        note: '桌面、文档和下载各用一个文件夹，别直接选 D 盘。有 OneDrive 备份就先确认文件齐全，找不到「位置」就先停下。',
        tutorials: [
          { label: '微软：文件夹位置改错时怎么办', url: 'https://learn.microsoft.com/zh-cn/troubleshoot/windows-client/shell-experience/change-personal-folder-location-fails#more-information' },
          { label: '微软：OneDrive 如何管理桌面备份', url: 'https://support.microsoft.com/zh-cn/onedrive/back-up-your-folders-with-onedrive' }
        ]
      },
      {
        id: 'windows-default-save',
        order: 4,
        difficulty: '简单',
        effect: '下次保存开始生效',
        title: '修改 Windows「新内容的保存位置」到 D 盘',
        summary: '把系统默认存放新应用、文档、图片和视频的磁盘改到 D 盘，减少以后自动写进 C 盘。',
        audience: 'C 盘偏紧、其他盘还有空位，想让后续新装应用和新文件默认落到 D 盘的人。',
        steps: [
          '打开「设置 → 系统 → 存储 → 高级存储设置 → 保存新内容的地方」。',
          '把“新的应用将保存到”、“新的文档将保存到”等条目按需改选为 D 盘。',
          '每改一项点一次「应用」，之后新安装的应用和新保存的内容就会默认写入目标盘。'
        ],
        note: '只影响以后新装和新存的内容，C 盘里已有的文件和程序不会自动搬走。',
        tutorials: [
          { label: '微软：释放 Windows 驱动器空间', url: 'https://support.microsoft.com/zh-cn/windows/experience/storage-filemanagement/free-up-drive-space-in-windows' }
        ]
      },
      {
        id: 'move-store-apps',
        order: 5,
        difficulty: '简单',
        effect: '移动完成后见效',
        title: '把微软商店应用直接「移动」到 D 盘',
        summary: '部分从 Microsoft Store 安装的应用支持系统自带的“移动”功能，不用卸载重装就能搬出 C 盘。',
        audience: '从微软商店装了不少应用或游戏，C 盘被应用本体占去较多空间的人。',
        steps: [
          '打开「设置 → 应用 → 已安装的应用」，按“大小”从大到小排序。',
          '找到占用较大、来自微软商店的应用，点右侧「··· → 移动」。',
          '选择 D 盘等有空位的磁盘，再点「移动」，等待进度完成即可。'
        ],
        note: '传统桌面安装包（exe）和系统自带组件没有“移动”按钮；移动过程中不要关闭设置窗口。',
        tutorials: [
          { label: '微软：管理或卸载 Windows 应用', url: 'https://support.microsoft.com/zh-cn/windows/apps/uninstall-or-remove-apps-and-programs-in-windows' }
        ]
      },
      {
        id: 'onedrive-files-on-demand',
        order: 6,
        difficulty: '简单',
        effect: '释放本地副本即见效',
        title: '开启 OneDrive「文件随选」，释放本地空间',
        summary: '已同步到云端的文件可改回“仅联机”，电脑上还能看到列表，但不再占 C 盘本地容量。',
        audience: '开启了 OneDrive 同步，桌面或文档在本地存了大量副本的人。',
        steps: [
          '点右下角托盘里的「OneDrive 云朵 → 齿轮设置 → 同步和备份 → 高级设置」。',
          '确认「按需文件（文件随选）」已打开；也可直接点这里的「释放磁盘空间」。',
          '打开资源管理器，右键不常离线用的 OneDrive 文件夹 → 选「释放空间」，图标变回蓝云即生效。'
        ],
        note: '变成蓝云图标后需要联网才能打开；确认文件已显示绿色对勾同步完成，再点「释放空间」。',
        tutorials: [
          { label: '微软：OneDrive 文件随选说明', url: 'https://support.microsoft.com/zh-cn/onedrive/save-disk-space-with-onedrive-files-on-demand-for-windows' }
        ]
      },
      {
        id: 'disable-hibernation',
        order: 7,
        difficulty: '一般',
        effect: '关闭后立即腾空',
        title: '关闭系统休眠，释放 C 盘大体积休眠文件',
        summary: 'Windows 默认开启休眠，并在 C 盘留一个随内存大小变化的大文件（hiberfil.sys），不用休眠就能关掉腾空间。',
        explanation: '「休眠」会把内存内容写进硬盘再彻底断电；平时只用「睡眠」或正常关机，通常用不到它。',
        audience: '台式机或平时只用睡眠/关机、从不用休眠功能，且 C 盘空间紧张的人。',
        steps: [
          '右键开始按钮 → 打开「终端（管理员）」或以管理员身份运行「命令提示符」。',
          '输入 powercfg /h off 后回车，系统会立即删除 C:\\hiberfil.sys 并腾出数 GB 空间。',
          '如果以后想恢复休眠或「快速启动」，同样在管理员终端输入 powercfg /h on 即可重新开启。'
        ],
        note: '关闭休眠会同时停用「快速启动」（对固态硬盘开机速度影响很小）；笔记本习惯合盖断电保现场的先别关。',
        tutorials: [
          { label: '微软：禁用和重新启用休眠', url: 'https://learn.microsoft.com/zh-cn/troubleshoot/windows-client/setup-upgrade-and-drivers/disable-and-re-enable-hibernation' }
        ]
      },
      {
        id: 'delivery-optimization',
        order: 8,
        difficulty: '简单',
        effect: '清理完成后见效',
        title: '关闭「传递优化」并清理系统更新共享缓存',
        summary: '关掉系统更新的 P2P 共享并删掉本地缓存，不影响正常接收 Windows 更新和商店下载。',
        explanation: '「传递优化」会把下好的系统更新留一份缓存并传给其他电脑；关掉后只从微软服务器直接下载。',
        audience: '家里只有一台常用电脑，不想系统在后台存更新共享缓存或占上传带宽的人。',
        steps: [
          '打开「设置 → Windows 更新 → 高级选项 → 传递优化」。',
          '关闭「允许从其他设备下载」开关，停止向其他电脑缓存和上传更新。',
          '再打开「设置 → 系统 → 存储 → 临时文件」，勾选「传递优化文件」后点「删除文件」。'
        ],
        note: '关闭后不影响 Windows 更新和微软商店正常下载；如局域网有多台电脑要同时更新，可按需再打开。',
        tutorials: [
          { label: '微软：Windows 更新传递优化说明', url: 'https://support.microsoft.com/zh-cn/windows/privacy/windows-update-delivery-optimization-and-privacy' }
        ]
      },
      {
        id: 'old-driver-packages',
        order: 9,
        difficulty: '简单',
        effect: '清理完成后见效',
        title: '清理升级后留下的旧版驱动程序包',
        summary: '每次更新显卡、声卡等驱动时，Windows 会把旧版驱动包留在仓库里方便回退，可用系统自带工具安全清掉已停用的旧版本。',
        explanation: '「设备驱动程序包」只清理已被新版本替代的旧驱动，不会影响电脑当前正在用的硬件驱动。',
        audience: '长期使用、更新过多次显卡或外设驱动，想安全给 C 盘腾空间的人。',
        steps: [
          '确认当前电脑和显卡等硬件运行正常、不打算回退旧版驱动，再在开始菜单搜「磁盘清理」并打开。',
          '选择 C 盘点「确定」，接着点左下角「清理系统文件」并再次选 C 盘进入。',
          '取消其他不需要的选项，只勾选「设备驱动程序包」查看占用，确认后点「确定 → 删除文件」。'
        ],
        note: '刚更新完新驱动还在观察稳定性时先别清；不要手动进系统文件夹 DriverStore 直接删文件。',
        tutorials: [
          { label: '微软：释放 Windows 驱动器空间', url: 'https://support.microsoft.com/zh-cn/windows/experience/storage-filemanagement/free-up-drive-space-in-windows' },
          { label: '微软：什么是驱动程序存储', url: 'https://learn.microsoft.com/zh-cn/windows-hardware/drivers/install/driver-store' }
        ]
      },
      {
        id: 'merge-partitions',
        order: 10,
        difficulty: '进阶',
        effect: '满足条件才可加容量',
        title: '给 C 盘增加容量（合并分区）',
        summary: '同一块硬盘上，C 盘右边紧挨着一块没分给任何盘的容量，才能直接加给 C 盘。这是加容量，不是清文件。',
        explanation: '「未分配」是硬盘上还没划给任何盘的空间。「扩展卷」可以把这块空间加给 C 盘。',
        example: '能加：[C 盘][未分配]。不能直接加：[C 盘][D 盘][未分配]。',
        audience: '在“磁盘管理”里，C 盘右边紧挨着黑色“未分配”块的人。',
        steps: [
          '先把重要文件备份到另一块硬盘或可靠的备份位置。',
          '按「右键开始按钮 → 磁盘管理」打开（需要管理员权限），确认 C 盘和未分配空间在同一块硬盘上。',
          '确认未分配空间紧挨 C 盘右侧，再右键 C 盘选「扩展卷」。按钮是灰色时，先看官方教程。'
        ],
        note: 'D 盘剩余空间不等于「未分配」。隔着别的分区，或不在同一块硬盘上，都不能直接加。别删分区或格式化。',
        tutorials: [{ label: '微软：给现有盘增加容量的条件和步骤', url: 'https://learn.microsoft.com/zh-cn/windows-server/storage/disk-management/extend-a-basic-volume' }]
      }
    ]
  },
  {
    id: 'software',
    title: '常用软件',
    subtitle: '微信/QQ 数据搬家、浏览器与下载工具改盘',
    items: [
      {
        id: 'wechat-move',
        order: 11,
        difficulty: '一般',
        effect: '旧文件搬走后见效',
        title: '把微信和 QQ 占用的空间挪出 C 盘',
        summary: '把电脑版微信或 QQ 的文件目录改到 D 盘、确认旧消息能打开后，再处理 C 盘旧副本，才算真腾出空间。',
        audience: '电脑版微信或 QQ 数据还在 C 盘，聊天图片、视频、群文件越攒越多的人。',
        steps: [
          '备份聊天记录和附件，再打开「微信设置 → 存储位置（或文件管理）」或「QQ 设置 → 存储管理」，以实际界面为准。',
          '点「更改」，选 D/E 盘上的目标文件夹，按微信提示（或 QQ 迁移提示）搬移。搬移时不要强行关闭。',
          '检查旧消息、图片和附件能否打开。确认已搬走，再处理 C 盘旧副本，没确认前不要删。'
        ],
        note: '只改位置不会腾出空间。确认旧聊天和附件能打开，再处理 C 盘旧文件，别直接剪切或覆盖。',
        tutorials: [
          { label: '腾讯：微信官方帮助（非移盘教程）', url: 'https://kf.qq.com/product/weixin.html', kind: 'help' },
          { label: '腾讯：QQ 官方帮助（非移盘教程）', url: 'https://kf.qq.com/product/QQ.html', kind: 'help' }
        ]
      },
      {
        id: 'new-content',
        order: 12,
        difficulty: '简单',
        effect: '下次下载开始生效',
        title: '以后下载直接存 D 盘，少占 C 盘',
        summary: '把浏览器和常用下载工具的保存位置改到 D/E 盘，以后下的文件就不往 C 盘放了。',
        audience: '经常下载大文件，且其他盘还有空位。',
        steps: [
          '先在 D/E 盘建一个“下载”文件夹，比如 D:\\下载。',
          '在浏览器里打开「设置 → 下载 → 更改位置」，选择刚建的文件夹。',
          '迅雷和网盘要分别改。下个小文件，确认它存到了新位置。'
        ],
        note: '只改以后下载的位置，已经下载的文件不会搬。',
        tutorials: [
          { label: 'Google：Chrome 下载位置', url: 'https://support.google.com/chrome/answer/95759?hl=zh-Hans' },
          { label: '微软：Edge 下载位置', url: 'https://support.microsoft.com/en-gb/microsoft-edge/change-the-downloads-folder-location-in-microsoft-edge-4049e93b-0ef6-e44f-aca0-7d5f37a39294' }
        ]
      }
    ]
  },
  {
    id: 'steam',
    title: 'Steam 游戏',
    subtitle: '游戏跨盘搬家、卸载残留与缓存清理、创意工坊瘦身',
    items: [
      {
        id: 'steam-move-games',
        order: 13,
        difficulty: '简单',
        effect: '移动完成后见效',
        title: '把已装的 Steam 游戏直接移到 D 盘',
        summary: '用 Steam 自带的存储空间管理，把 C 盘里的游戏整套搬到 D 盘，不用重新下载。',
        audience: 'Steam 游戏不小心装在了 C 盘，想搬到其他盘又不想重下几十 GB 的人。',
        steps: [
          '打开「Steam → 设置 → 存储空间」，点顶部下拉框选「添加驱动器」，先在 D 盘建一个 Steam 库。',
          '切回 C 盘的 Steam 库，勾选要搬走的游戏，再点右下角「移动」。',
          '选择 D 盘的新库并确认，等进度跑完再启动一次游戏，确认能正常运行。'
        ],
        note: '移动前先关闭游戏并确认目标盘空间足够；不要直接手动剪切游戏目录。',
        tutorials: [
          { label: 'Steam 客服：移动安装文件和游戏', url: 'https://help.steampowered.com/zh-cn/faqs/view/4BD4-4528-6B2E-8327' }
        ]
      },
      {
        id: 'steam-leftover-cleanup',
        order: 14,
        difficulty: '一般',
        effect: '清理完成后见效',
        title: '清理卸载游戏后的残留文件夹与下载缓存',
        summary: 'Steam 卸载游戏后常会留下自建配置、Mod 残留和失败的下载缓存，可以逐项清干净。',
        audience: '卸载过不少 Steam 游戏或常更新大作，觉得硬盘空间没完全腾出来的人。',
        steps: [
          '打开「Steam → 设置 → 下载 → 清除缓存」，先清掉中断或卡住的下载临时文件。',
          '打开「Steam → 设置 → 存储空间 → ··· → 浏览文件夹」，进入 steamapps → common 检查已卸载游戏的同名目录。',
          '核对确认里面没有还要保留的本地存档或补丁，再把已卸载游戏的残留目录移入回收站。'
        ],
        note: '不要删仍在玩的游戏目录，也不要删 steamapps 里的 appmanifest_*.acf 清单文件。',
        tutorials: [
          { label: 'Steam 客服：清除下载缓存', url: 'https://help.steampowered.com/zh-cn/faqs/view/6AD7-820D-8BE5-E51F' },
          { label: 'Steam 客服：卸载 Steam 说明', url: 'https://help.steampowered.com/zh-cn/faqs/view/3C73-90F9-F600-0266' }
        ]
      },
      {
        id: 'steam-workshop-cleanup',
        order: 15,
        difficulty: '简单',
        effect: '取消订阅后见效',
        title: '取消不玩的创意工坊订阅，清掉隐藏 Mod 大户',
        summary: '创意工坊的壁纸、地图和 Mod 经常悄悄占掉几 GB 到几十 GB，卸载游戏也不会自动退订。',
        audience: '用过 Wallpaper Engine 或装过大量游戏 Mod，workshop 文件夹占空间很多的人。',
        steps: [
          '在 Steam 库里打开对应游戏（或「个人资料 → 创意工坊 → 已订阅的物品」），查看所有已订阅内容。',
          '把不用的壁纸、地图或 Mod 点「取消订阅」，不再玩的游戏可直接点「取消全部订阅」。',
          '等 Steam 自动清完订阅后，再去 steamapps → workshop → content 核对是否还有残留大目录。'
        ],
        note: '务必先在 Steam 里取消订阅，否则只手动删 workshop 文件夹会被 Steam 自动重新下载回来。',
        tutorials: [
          { label: 'Steam 创意工坊官方页', url: 'https://steamcommunity.com/workshop' },
          { label: 'Steam 客服：更新与安装问题', url: 'https://help.steampowered.com/zh-cn/faqs/view/21F5-8D5D-0141-7A5E' }
        ]
      }
    ]
  }
]
