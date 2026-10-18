# 文件扫描进度统一

用户要求所有文件扫描过程使用日常清理页同样的进度条。沿用白底、克莱因蓝、5px 细线和现有字号，不新增卡片、不改变页面布局。

## 实现

- 共用 `src/components/ScanProgress.vue`：有真实百分比时按实际值填充；没有总量时只显示动态蓝色片段，不设置 aria-valuenow，不伪造 100%。系统选择减少动效时停止动画，保留可见指示。
- 覆盖日常扫描、大文件、重复文件、应用文件与空间补充、磁盘监管、空间全盘统计/目录展开、搜索、卸载历史/旧残留检查、卸载后文件检查、文件本地说明/文件夹完整统计、回收站统计和报告扫描。
- 已检查数量沿用现有扫描回调，仅在接口实际报告时展示。原取消、停止、错误处理、扫描范围、删除权限、后台策略和接口未改。
- 磁盘监管扫描中不再同时显示“尚无磁盘记录”；已有结果仍可显示，首次扫描只显示实际进行状态。
- 不恢复已退役的旧扫描页面，也不为无窗口后台任务弹出新窗口。

## 独立验证

- `scripts/verify-scan-progress.cjs`：17 组检查通过，覆盖真实 70% 填充宽度、未知总量、完成/失败/取消、已有计数、减少动效、1180/620/390 窗口和各扫描入口。模拟接口，不操作真实用户文件或调用模型。最新隔离输出 `C:\Users\qsrgu\AppData\Local\Temp\tv-scan-progress-TqxOt3`。
- `verify-disk-monitor.cjs`：23 组现有回归通过，输出 `C:\Users\qsrgu\AppData\Local\Temp\tv-monitor-ui-pGKivg`。
- `verify-drive-state.cjs`：目录与磁盘切换、迟到结果、删除后失效等回归通过，输出 `C:\Users\qsrgu\AppData\Local\Temp\tv-drive-regression-5efILw`。
- 已查看大文件窄屏和日常 70% 截图，实际蓝色宽度和文字适配正常。
- 新进度脚本已纳入 release-check，完整交付清单现为 33 项。尚未据此更新安装版；必须从当前源码完成全部验收和安装包核验后更新。

## 待交付

2026-10-12 已完成整体验收与真实安装更新。下面的启动过程是历史记录，最终证据见“完成交付”。

使用唯一交付入口，不复用上轮旧收据；更新前检查 TV 状态，不强制关闭。保留最新和最近一个受管理完整旧版，用户配置和资料不动，不提交或推送 Git/GitHub。

完整验证已启动，PID 35096，持久日志 `C:\Users\qsrgu\AppData\Local\Temp\trashvoid-delivery-run-05owkc\delivery.log`。未指定 install-dir，因此本阶段不会修改真实安装目录。接续时先读取该日志和进程状态，不重复启动；完整结果和安装包核验成功后，再检查 TV 是否运行并通过统一入口 resume 更新。

## 完成交付

2026-10-12 全部验收和安装包核验通过后，用户明确回复已完全退出 TV；再次核对进程数为 0，再执行 `node scripts/deliver.cjs --resume --install-dir "D:\Download\TrashVoid"`，更新返回 `updated-complete`。未强制关闭用户程序。

- 后台 538 项通过，失败/取消/跳过均为 0。
- 整体验收 33 项全部通过，报告 `C:\Users\qsrgu\AppData\Local\Temp\trashvoid-release-check-GrXs1n\report.json`。
- 新增进度界面检查 17 组通过，取消、失败、窄窗口、实际填充宽度和减少动效均验证；其余原有扫描和文件操作回归通过。
- 受控内容核验 98 项匹配，候选与安装目录一致；`UserDataChanged=false`，临时更新凭据已清除。
- 交付记录 ID：`f7a50068-e41a-48ef-82fc-2d881dd1bba6`。
- 源码指纹：`2f505cbaa3ccb1c96875a2d329ff196227449357a9f666e6f84ca53e9a8230f3`。
- 候选与已安装 ASAR SHA256：`51454f876c47df5f4d7ec8f6bf7a4a91c16c1ca8c298913a97de9cfcdea1e49f`。
- 安装包 `release\TrashVoid Setup 0.1.0.exe` SHA256：`6bc448b387a0379c8cf06cc4fb8184d29e7530cd635235952d3cda01d1620b9d`。
- 最近完整旧版 `D:\Download\TrashVoid.previous`，ASAR SHA256：`233cc9093616c25e09eb5f537808c4ed2a85904b655fbaedd94da76a2099ec31`。
- 更旧受管理备份按统一流程移入回收站；配置和资料未改，未知文件没有自行删除，没有提交或推送 Git/GitHub。

后续可在尚未报告数量的扫描入口补充“当前检查位置”和耗时回调，进一步解释等待过程；未知总量仍不得以时间、预算上限或随机数伪造完成百分比。
