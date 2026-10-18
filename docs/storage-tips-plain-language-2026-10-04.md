# 冷门技巧白话改写

用户指出技巧解释不直接、专业名词没有转化。本轮只修改当前五条技巧的说明与展开排版，保留原主题、排序、功能入口和蓝白风格。

- 先用日常话说收益和限制，再说明术语；保留真正的系统菜单名，方便找到按钮。
- 还原点解释为用于回到以前系统状态的记录，不是照片、聊天记录等个人文件备份；说明现有占用很少时不能明显省空间，降低上限可能丢失旧恢复状态。
- 分区解释为同一块硬盘划出的不同区域，未分配解释为尚未划给任何盘的容量，扩展卷解释为给选中盘增加容量。
- 扩容给出两种位置例子，保留同一实体硬盘、C 盘右侧紧邻、管理员权限、先备份、不删除分区/格式化强行操作等条件。明确 D 盘内剩余空间不是未分配容量，不实际调整分区。
- 下载位置明确只影响以后下载；个人文件夹移动给出各自独立的目标示例，并保留 OneDrive 数据和系统设置记录风险。
- 微信强调旧记录/附件真正搬走并确认可用后，才处理原文件。现有腾讯链接是微信 2.6.3–3.9.12 换电脑教程，不再冒称适用于全部新版改盘；没有应用内搬移功能时不指导手动覆盖或剪切数据。
- 15 个短操作步骤用编号显示；术语说明、适用对象、注意事项与教程分开，保持折叠列表，不添加操作按钮。

## 官方来源核对

核对日期：2026-10-04。

- 微软：扩展现有盘的条件与步骤：https://learn.microsoft.com/zh-cn/windows-server/storage/disk-management/extend-a-basic-volume
- 微软：系统保护：https://support.microsoft.com/zh-cn/windows/experience/backup-recovery/system-protection
- 微软：个人文件夹位置问题：https://learn.microsoft.com/zh-cn/troubleshoot/windows-client/shell-experience/change-personal-folder-location-fails
- 微软：OneDrive 文件夹备份：https://support.microsoft.com/zh-cn/onedrive/back-up-your-folders-with-onedrive
- Google Chrome 下载位置：https://support.google.com/chrome/answer/95759?hl=en
- 微软 Edge 下载位置：https://support.microsoft.com/en-gb/microsoft-edge/change-the-downloads-folder-location-in-microsoft-edge-4049e93b-0ef6-e44f-aca0-7d5f37a39294
- 腾讯旧版换电脑保留记录：https://kf.qq.com/faq/190425ZFBzqa190425ZNNzQv.html

## 验证与安装

内容单元测试、专用技巧界面测试、可读列表回归与生产构建通过。验证五个主题、15 个步骤、限制与风险说明、390/960/1180 px 文字换行，以及七个教程按钮的模拟链接回调；没有搬动用户文件、调整系统设置或分区。

已更新 `D:\Download\TrashVoid\resources\app.asar`，更新标记 `20261004133644`。75 个包文件与当前源码/构建匹配；SHA256 为 `F8CC171DEAC8F822529C69590EE0B233A1A73FAD861C4DFBA0061FB161133ECA`。

保留上一版 `app.asar.backup-20261004-134111-942`；更早的单个安装备份按两版策略移除。未提交或推送 Git/GitHub，未处理其他任务留下的文件。

## 后续：微信教程改为同电脑移盘

用户要求直接链接如何移到其他盘，而不是换电脑。教程按钮已替换为“华为官方图文：把微信文件移到 D 盘”：https://consumer.huawei.com/cn/support/content/zh-cn15888193/ 。提示阅读“迁移 C 盘中的个人数据文件”一节；该教程用旧版“文件管理”入口。4.0.3 的“账号与存储 → 存储位置”入口依据 https://consumer.huawei.com/cn/support/content/zh-cn15962333/ 核对，不保证后续全部版本一致。保留备份、不手动剪切覆盖、等待自身搬移、检查旧记录和附件后才考虑原副本等限制。

再次通过内容单元测试、技巧界面测试（五条技巧、15 步、七个教程按钮、390/960/1180 px 换行）、生产构建与打包。界面证据：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-storage-tips-uR87VM`。75 个包文件匹配后，在 TV 退出时更新安装版，SHA256：`1BA7A4A6F000B694209D57811150C35D666CB1C37DC6B25F8AA5E19B6E9555B6`。

仅保留本轮新版与上一版 `app.asar.backup-20261004-151511-744`；旧备份 `app.asar.backup-20261004-134111-942` 按两版策略删除（不再保留该安装归档）。未移动用户微信数据，未提交/推送 Git。

## 后续：统一为功能提供方来源（当前有效规范）

以上华为教程替换记录是历史过程，不代表当前界面。按用户要求，软件功能引用软件自身提供方，Windows 功能引用微软；不使用其他电脑品牌、门户或社区用户文章替代。五个主题当前共七个链接：微软五个、Google 一个、腾讯一个。

微信未查到直接匹配的腾讯官方公开移盘教程，已移除华为按钮及其具体版本断言，替换为腾讯客服微信专区 `https://kf.qq.com/product/weixin.html`，按钮明确“非移盘教程”，注意事项解释来源缺口。现有文字只作为按客户端实际菜单操作的提示，不冒称腾讯教程，保留备份、不可强关迁移、验证记录附件和不盲删原目录。没有恢复旧换电脑链接。

增加逐主题来源域名测试（精确匹配功能提供方，不接受子域名仿冒或其他品牌），界面测试验证微信帮助标签、缺口说明、七个按钮回调和390/960/1180 px 换行。两项内容测试、界面测试、构建、打包均通过；界面证据 `C:\Users\qsrgu\AppData\Local\Temp\trashvoid-storage-tips-u6TE3v`。未测试真实微信搬移，也未修改任何微信数据。

TV 退出时完成更新，75 个包文件匹配，当前安装 SHA256：`F8417E84B209F9FC570040AC4F3792DEF6261579C384899D0F337BD79F4E4BF6`。保留上一版 `app.asar.backup-20261004-152259-010`，按两版策略删除更早的 `app.asar.backup-20261004-151511-744`（该安装归档不再保留）。未提交或推送 Git/GitHub。
