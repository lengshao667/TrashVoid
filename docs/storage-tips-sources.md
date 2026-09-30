# “冷门技巧”的来源与取舍

当前核对日期：2026-09-30。界面有 5 条技巧，标题统一为“冷门技巧”。按上手难度和见效时间排序：先介绍能腾出已有空间的操作，再介绍只影响以后下载的设置，最后列出有条件限制的分区扩容。

- 下载位置：用 [Chrome 官方教程](https://support.google.com/chrome/answer/95759?hl=zh-Hans)和 [Edge 官方教程](https://support.microsoft.com/en-gb/microsoft-edge/change-the-downloads-folder-location-in-microsoft-edge-4049e93b-0ef6-e44f-aca0-7d5f37a39294)核对。修改浏览器默认下载目录；不再用 Windows“保存新内容的位置”代替浏览器下载设置。
- 桌面、文档、下载：按 [微软个人文件夹移动说明](https://learn.microsoft.com/zh-cn/troubleshoot/windows-client/shell-experience/change-personal-folder-location-fails#more-information)操作“属性 → 位置 → 移动”，各目录独立选择目标。
- 微信文件：依据 [腾讯客服迁移说明](https://kf.qq.com/faq/190425ZFBzqa190425ZNNzQv.html)，更改保存位置，按版本提示迁移；手动处理须退出后复制，确认可读取后再清理旧副本。
- 还原点上限：依据 [微软系统保护说明](https://support.microsoft.com/zh-cn/windows/experience/backup-recovery/system-protection)，调整空间上限，说明失去较旧还原点的影响。
- 合并分区：依据 [微软扩展卷教程](https://learn.microsoft.com/zh-cn/windows-server/storage/disk-management/extend-a-basic-volume)，仅在同一块磁盘上且未分配空间紧邻 C 盘时使用系统自带“扩展卷”；扩容不会清理文件。

## 2026-09-28 的历史研究记录

当时核对日期：2026-09-28，该版本共有 13 条。以下是历史来源记录，不代表当前界面条目数量。操作说明以软件官方或项目作者文档核对，未运行讨论中的脚本，也未把社区所称的节省容量当作保证。

本次社区线索包括[贴吧 AppData 讨论](https://tieba.baidu.com/hottopic/browse/hottopic?topic_id=2329616)、[贴吧游戏存档主题](https://tieba.baidu.com/mo/q/newtopic/topicTemplate?topic_id=3022688)、[抖音 OneDrive 讨论](https://www.douyin.com/video/7609500725135166755)、[抖音 C 盘整理讨论](https://www.douyin.com/video/7078113109864484103)、[WSL 官方仓库空间回收议题](https://github.com/microsoft/WSL/issues/4699)，以及 ComfyUI、CompactGUI 的作者文档。

| 技巧 | 核对依据与关键边界 |
| --- | --- |
| OneDrive 本地副本 | [微软 Files On-Demand](https://support.microsoft.com/en-us/onedrive/save-disk-space-with-onedrive-files-on-demand-for-windows)：释放空间保留云端内容，删除则会同步删除；离线可用性会改变。 |
| Windows.old | [微软删除旧系统教程](https://support.microsoft.com/zh-cn/windows/deployment/install-upgrade/delete-your-previous-version-of-windows)：移除旧安装后失去该回退途径。 |
| 新内容保存位置 | [微软存储设置](https://support.microsoft.com/zh-cn/windows/experience/storage-filemanagement/storage-settings-in-windows)：配置新内容的默认磁盘。 |
| 存储感知 | [微软配置教程](https://support.microsoft.com/zh-cn/windows/experience/storage-filemanagement/manage-drive-space-with-storage-sense)：下载与云内容规则需单独检查。 |
| Steam 游戏移盘 | [Steam 官方移动教程](https://help.steampowered.com/zh-cn/faqs/view/4BD4-4528-6B2E-8327)：通过存储空间界面移动游戏，存档位置由游戏决定。 |
| 共用模型 | [ComfyUI 官方配置示例](https://github.com/Comfy-Org/ComfyUI/blob/master/extra_model_paths.yaml.example)：使用现有模型目录，先验证加载再核对重复文件。 |
| 游戏透明压缩 | [CompactGUI 作者说明](https://github.com/IridiumIO/CompactGUI)：收益因文件而异；README 明确不建议用于 Windows 11 的 DirectStorage 游戏。 |
| 扩展分区 | [微软扩展卷教程](https://learn.microsoft.com/zh-cn/windows-server/storage/disk-management/extend-a-basic-volume)：相邻、同一磁盘的未分配空间；不把 D 盘空闲量误称为可直接并入。 |
| 存储池 | [微软 Storage Spaces](https://support.microsoft.com/en-us/windows/experience/storage-filemanagement/storage-spaces-in-windows)：至少两块额外驱动器，创建涉及格式化，简单模式无故障保护。 |
| 休眠文件 | [微软关闭与恢复休眠](https://learn.microsoft.com/en-us/troubleshoot/windows-client/setup-upgrade-and-drivers/disable-and-re-enable-hibernation)：关闭会影响休眠与混合睡眠，不描述为人人适用。 |
| WinSxS | [微软组件存储清理](https://learn.microsoft.com/zh-cn/windows-hardware/manufacture/desktop/clean-up-the-winsxs-folder?view=windows-11)：使用系统工具；直接删除有风险，ResetBase 会失去卸载现有更新的能力。 |
| Docker | [占用统计](https://docs.docker.com/reference/cli/docker/system/df/)与[分类清理](https://docs.docker.com/engine/manage-resources/pruning/)：先分清镜像、构建缓存和数据卷。 |
| WSL 虚拟磁盘 | [微软 WSL 磁盘说明](https://learn.microsoft.com/zh-cn/windows/wsl/disk-space)与[compact vdisk](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/compact-vdisk)：动态盘需满足卸载或只读附加条件；不能直接删环境虚拟磁盘。 |

验证了正式构建、13 条内容的折叠展示、教程按钮的 URL 传递，以及 1180/640 宽度的布局。链接核对表示当次可以检索或打开相应文档，不是对第三方页面永久可用的承诺。

已在 TV 退出时更新现有安装版。安装文件 SHA-256：`E6289CA5A267FC2D6FE3E5DDD7BE5B44B8CCACB02B4A2B5A0BE8CAEA95A4660B`。

- 更新前备份：`C:\Users\qsrgu\AppData\Local\Temp\TrashVoid-app.asar-backup-tips-2e1cc2a5f3ff484abbd74dd7a5c343d3.asar`
- 界面预览：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-more-tips-qecDdC`
