# 清理扫描说明与 Steam 缓存规则交付

2026-10-19 完成用户已确认的三项收尾工作：精简扫描说明、只补精确 Steam 缓存规则、固定样本复核后更新桌面版。本阶段结束，不追加扩展目标。

## 已安装和验证

- 唯一入口：`pnpm deliver --install-dir "D:\Download\TrashVoid"`。较早一次验证中断，没有拼接其报告，重新完成全流程。
- 后台测试 718/718 通过，失败、取消、跳过均为 0，完整交付 42/42 环节通过。
- 报告：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-release-check-638b330d-6b72-49f2-80ab-9035723db54a\report.json`。
- 交付凭据：`7c19aea1-0ca0-4198-966c-28c8441509ce`，交付后 validateReceipt 实际通过。
- 源码指纹：`573c23b0f27aaf4e35621d32dc65eace099b435e45582823c628e7a098596a44`。
- 已安装 ASAR SHA256：`fc619e28ecc85275c0d7950655dcaa2535226cb0dea228e89cb3dae84af5a549`。
- 安装目录 `D:\Download\TrashVoid` 的 77 个外部文件清单与交付凭据完全一致。安装包受控内容验证为 118 项，两种计数口径不同。
- ASAR 中实际读取确认 68 条规则，新增三条 Steam 规则均为 revision 1，保留期 168 小时，必须确认软件已关闭，风险为 caution。缓存布局代码也在本次安装中，不是单独覆盖规则到旧引擎。
- `D:\电脑管家迁移文件\TrashVoid.lnk` 仍指向 `D:\Download\TrashVoid\TrashVoid.exe`，目标存在。
- 完整旧版 `D:\Download\TrashVoid.previous` 的 ASAR SHA256 为 `56c1d17a77a6f27e1e9420602a153cf79dbb71011a88e85f90b640092f8ee2f7`，即上一阶段 65 条规则版本。没有残留 stage/retired 安装目录。
- 更新器确认 UserDataChanged=false，没有强制关闭 TV，没有推送 Git/GitHub，没有启动真实扫描或清理真实用户文件。仍为未签名开发构建。

## 实际改进

两种清理页共用一个默认收起的“扫描说明”，查看候选、保留、未纳入清单和未读取位置。未读取不等同于空目录，各条规则的重叠记录不相加伪造文件总数。普通扫描也遵守忽略目录，不再遍历被忽略的子目录，受保护文件不进入展示候选。

Steam 仅纳入已观察布局的三个独立缓存子目录：`htmlcache\Default\Cache\Cache_Data`、`htmlcache\Default\Code Cache`、`htmlcache\Default\GPUCache`。不删除整个 htmlcache，不动账号、浏览器数据库、游戏或存档。文件名和目录结构需符合缓存布局，最近一周的文件保留，清理前核对 Steam、网页和覆盖层进程，默认不选中。

同一组合成样本已验证普通扫描、索引扫描及执行前核验一致，包括忽略文件和目录、近期缓存、私人文件、异常布局、未知占用状态等反例。界面检查覆盖 1180/680/390 像素宽度、折叠键盘操作和 2501 项分页选择。

本机只读观察到 2315 个符合布局及保留期的文件，183291863 字节（约 174.8 MiB），另有 198 个近期文件保留。按正式流程分批用途复核，2315/2315 一致。这是当时的候选容量，不是释放空间，也不代表所有 Steam 版本均已实测。

## 资源退役与后续取舍

本轮独立 UI 测试临时目录 `C:\Users\qsrgu\AppData\Local\Temp\qa-e4b7e75ac4fb4063a9ba0be6d6d1742c` 已在确认无进程引用、无链接和独占文件可读后移入回收站，共 9718779 字节。四张验证截图已复制核对哈希并保留在 `.trashvoid-private/steam-qa-evidence-2026-10-19`，未清空回收站。当前验收报告与必要诊断记录保留，不触碰来源不明的资源目录。

后续优先用同一批样本回归和明确漏项修复衡量质量，不继续以规则数量或两次不同时间的清理总量扩大目标。
