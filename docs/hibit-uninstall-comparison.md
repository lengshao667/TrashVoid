# TV 与 HiBit：基础识别和卸载差异

更新日期：2026-09-27。范围为本次改造后的 TV 源码、模拟测试和本机只读清单快照。HiBit 一侧依据官方功能页和更新记录；没有用同一批应用执行两款软件的真实卸载对比，因此不把功能数量当成准确率或清除率。

## 本次已完成

- 修复点击卸载时的 `An object could not be cloned`：Vue 响应式引用不直接跨 Electron 通信，仅发送白名单中的字符串编号、来源及建议令牌。应用、搜索、清除建议三个入口都覆盖。
- 卸载入口失效时区分原应用文件仍在、原位置已不存在、原磁盘离线及无法核实，显示对应说明并支持重新检查。不把过期安装登记当作仍正常安装的证据，也不把删除目录当作卸载。
- 支持精确登记的 NVIDIA 官方 `NVI2.DLL,UninstallPackage` 模式：限定 HKLM 组件编号、系统 Rundll32 和官方库路径，检查微软/NVIDIA 有效签名、文件哈希、无目录链接及架构匹配；确认后和启动前再次核对。其他脚本、任意 DLL 或任意系统宿主仍拒绝。
- Windows 辅助进程使用系统内置模块路径，避免从 PowerShell 7 环境启动 Windows PowerShell 时误加载不兼容模块；不降低签名或身份校验。
- 移除辅助迁移界面、相关 IPC 接口和迁移模块；旧模块与测试源码保留在本次临时备份中。
- 应用管理、搜索结果、清除建议三个入口统一为 TV 内的卸载确认窗口，不再复制名称或跳转 Windows 应用搜索页。
- 普通桌面应用调用当前登记的卸载程序；MSI 产品使用 Windows Installer 的卸载操作，禁止强制重启；Windows 应用包只从当前账户卸载；登记的 Steam 卸载 URI 交给 Steam 确认。
- 真正执行前重新读取身份及卸载登记。确认过期、其他窗口的确认、登记变化、受保护包、无法唯一匹配的条目均不能直接执行。
- 卸载程序退出后重新检查登记。分别展示已移除、已取消、失败、需要重启或尚未确认；进程返回成功码不直接等同于应用已卸载。
- 卸载前记录有界目录快照和直接指向该应用的当前用户登记；卸载确认完成后，可逐项预览原安装目录中的文件、失效启动登记和 App Paths 登记。无默认勾选，不自动清理。
- 只有卸载前已记录、卸载后未变化的程序文件或日志/临时文件才可供选择；配置、存档、账号、插件、游戏库和未知类型保留。共享目录、链接、硬链接、忽略项、重装应用、运行依赖无法核实等情况会阻止文件处理。
- 残留处理独立读取包含隐藏组件的完整安装登记，不使用可能不完整的界面清单判断“应用不存在”。清理前再次核对文件、登记和运行引用，捕获卸载快照后也重新核对卸载入口。
- 所选文件逐项放入系统回收站，限定范围的注册表项先加密备份再移除。“更多 → 清理恢复记录”可跨重启查看并恢复；不覆盖原位置的新文件、新登记，也不在重装应用后自动恢复。
- 修正大小与版本列重叠，以及有明确程序路径时仍可能与异地同名候选程序合并的问题。

## 初轮基础清单快照

以下是引入 NVIDIA 特殊宿主适配之前的快照，应用安装变化后数字会变化；本轮的新核验结果见后文。

| 项目 | 结果 |
| --- | ---: |
| TV 读取到的桌面卸载登记 | 96 |
| 独立 PowerShell 读取相同四个注册表来源 | 96 |
| Windows 应用包 | 109 |
| 主清单条目及唯一 ID | 205 / 205 |
| 未找到对应安装登记的补充程序线索 | 11 |
| 大小尚未取得的主清单条目 | 110 |
| 标记有卸载入口的条目 | 199 |
| 能准备标准桌面卸载计划 | 55 |
| 能准备 MSI 卸载计划 | 23 |
| 能准备当前账户应用包卸载计划 | 104 |
| 卸载程序路径失效或不存在 | 11 |
| 使用暂不支持的脚本或系统宿主 | 6 |

因此，199 个带入口的条目中，182 个通过了卸载计划准备检查。这里检查的是登记、参数和入口文件存在性，没有实际执行这些卸载程序，不能据此保证 182 个应用都能卸载成功。

本轮桌面登记读取约 546 ms；补充来源读取与卸载计划检查合计约 4.6 秒。该数据不含 Electron 图标提取和界面绘制，不是启动速度基准。与独立注册表计数一致说明没有在本次解析中丢掉这些登记项，也不意味着每条登记都对应一个仍正常安装的应用。

## 与 HiBit 的差距

| 能力 | 当前 TV | 仍存在的差距 |
| --- | --- | --- |
| 基础应用清单 | 桌面安装登记优先，随后读取当前用户应用包，快捷方式和便携程序另列为线索 | HiBit 的内部识别源和去重细节未公开；尚未取得同范围导出数据逐项比对，不能宣称识别准确率相同 |
| 名称、版本、发布者、架构 | 优先保留系统登记；有对应程序时读取二进制架构 | 部分应用没有大小、图标或友好名称；TV 尚未完整统计应用包体积。HiBit 更新记录包含应用体积、图标及名称处理的持续改进 |
| 标准卸载 | 直接启动 EXE、MSI、当前账户 AppX/MSIX 卸载，支持 Steam 和身份/签名核实的 NVIDIA 官方宿主入口 | 失效路径需要修复安装登记或原安装程序；不泛化执行其他脚本或任意 Rundll32 命令，不能宣称全面兼容 |
| 卸载后残留 | 卸载前后快照核对，原安装目录文件逐项预览；仅处理确认失效的 HKCU Run/RunOnce 单值、简单 App Paths 项 | HiBit 已有更完整的残留搜索及程序日志数据库；TV 不清理任意厂商配置键、服务、计划任务，也不遍历各处 AppData 猜测归属 |
| 失效入口 / 强制卸载 | 明确提示入口失效，不直接删除整目录 | 尚无 HiBit 的强制卸载能力 |
| 批量和安装监控 | 每次处理一个应用 | 尚无批量卸载、安装监控日志和重启后继续卸载流程 |
| 残留操作恢复 | 加密持久化恢复日志；文件使用系统回收站，登记保留原类型和值；处理中断保留记录，冲突不覆盖 | 文件备份不是独立副本，清空回收站后无法恢复；原目录变化时跳过。恢复只还原 TV 清理的残留，不还原卸载程序已删除的应用 |

HiBit 的强制卸载、批量处理、安装监控和商店应用管理由其[官方功能页](https://www.hibitsoft.ir/Uninstaller.html)列出；残留日志数据库、文件与注册表备份，以及重启后继续卸载等能力见[官方更新记录](https://www.hibitsoft.ir/HiBitUninstaller/Changelog.txt)。这些是产品能力资料，不是本次独立实测结论。

## 验证范围

### 本轮错误修复与兼容改进

- 先使用真实 Electron 28、生产 preload、上下文隔离和 IPC 复现截图报错，确认错误发生在主进程处理器收到请求之前。修复后同一测试走通三个卸载入口及残留清理、恢复；没有通过模拟 API 绕开通信。
- 新增响应式对象序列化、失效入口分类、NVIDIA 白名单、组件身份、签名/哈希、架构、引用参数和确认后变化测试。
- 本机只读核验：96 条普通桌面登记；6 个 NVIDIA 条目全部通过新卸载计划检查，实际执行次数为 0。确认傲软投屏的 `D:\ApowerMirror` 和登记的 `unins000.exe` 当前不存在，返回“原安装位置已不存在”的诊断，不产生可执行确认令牌。
- WindowsPowerShell 的签名模块最初受继承的 PowerShell 模块路径影响无法加载；固定到系统内置模块目录后，本机签名核验通过。这也说明模拟测试不能替代 Windows 环境验证。
- 全量后端测试已扩展至 236 项，串行运行全部通过；正式构建也通过真实 Electron 通信流程测试。实际卸载与删除仍只使用隔离的模拟操作，不改动用户真实应用或驱动。

通信依据：[Electron IPC 序列化要求](https://www.electronjs.org/docs/latest/api/ipc-renderer)、[contextBridge 支持的数据类型](https://www.electronjs.org/docs/latest/api/context-bridge)。特殊宿主限制依据：[Microsoft Rundll32 文档](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/rundll32)；NVIDIA 具体入口来自本机现有卸载登记及签名证据，不把这一模式推广为任意 DLL 的卸载方法。

### 前轮残留恢复验证

70 个定向后端测试通过，覆盖卸载计划、Windows 参数与引号、受保护条目、MSI 编号对应、确认有效期、窗口归属、并发拦截、登记变化、取消与退出状态、登记移除、链接和共享目录，以及应用识别、搜索和清除建议回归。新增残留测试覆盖快照变化、私人数据、运行引用、备份失败、处理中断、回收站内容变化、重装冲突、跨实例恢复、加密记录损坏和登记范围限制。

全量后端测试串行运行 225 项全部通过。首次并行运行 224/225 通过，AI 请求超时测试采用 20 毫秒的极短模拟时限，在并行负载下失败；未改动 AI 业务逻辑，串行复测通过。该计时用例仍有并行运行不稳定性。

模拟界面检查通过：应用管理、搜索、清除建议入口；卸载/清理/恢复确认前不执行；取消不执行；完成后刷新清单；残留默认未选和保护项不可选；操作中禁用关闭；恢复记录页面重载后仍可打开；恢复结果；窄窗口表格内部横向滚动；迁移入口移除；大小和版本列无重叠。生产构建通过。此次没有卸载任何真实应用，也没有删除真实卸载残留。

新增 Windows 辅助脚本已做语法和范围校验，并在本机实际执行只读归属查询：读取 172 条包含隐藏组件的登记。此计数与前面的 96 条普通应用登记口径不同，不代表新增识别了 76 个普通应用。不存在的测试路径匹配到 0 条残留登记。注册表删除、恢复和文件清理采用模拟对象/临时文件验证，未用真实应用破坏性测试。

Windows 行为依据：[卸载登记字段](https://learn.microsoft.com/en-us/windows/win32/msi/uninstall-registry-key)、[MSI 标准参数](https://learn.microsoft.com/en-us/windows/win32/msi/standard-installer-command-line-options)、[当前账户应用包卸载](https://learn.microsoft.com/en-us/powershell/module/appx/remove-appxpackage?view=windowsserver2025-ps)。

## 本轮部署记录

### 大文件、滚动与新手指引（已安装）

大文件扫描结果加入逐项“移入回收站”入口：仅对非系统、非应用目录且可辨认的普通文件开放。服务端保存限时扫描凭证，按窗口核对身份；确认后重新检查登记应用、忽略路径、文件大小、修改时间和目录链接，再移入回收站。受保护项目显示禁用状态，可重新扫描取得新凭证。

从应用、搜索等页面回到清理主页时恢复到顶部，已在主页再次点击“清理”也会回到顶部。新手指引覆盖当前的扫描、磁盘、文件分析、空间、应用、重复文件、大文件、搜索、回收站、设置和更多入口；逐一核对了高亮目标。

服务端 24 项相关测试和正式构建的浏览器及 Electron 通信流程通过；大文件确认、取消和回收站处理使用模拟对象，没有移动用户的真实文件。用户退出 TV 后已更新安装版，安装文件与候选包 SHA-256 一致。

- 候选包：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-large-guide-673217ff390b4834b375bbc4c3ced2bf\win-unpacked\resources\app.asar`
- 候选 SHA-256：`EE1229CD187796617C8134D5FA232CD9637EE47B88057E32E28B81681A452DC3`
- 更新前备份：`C:\Users\qsrgu\AppData\Local\Temp\TrashVoid-app.asar-backup-large-guide-63c89c4ae88641b29ca7a39819d6feb9.asar`
- 界面验证截图：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-readable-lists-fqhGlk`
- 正式构建通信验证：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-ipc-test-VV5JyF`

### 最新：主页与颜色标记整理（已安装）

主页保持清理与文件识别左右并列，文件识别卡片填满右侧，移除右下角空间摘要和底部清理边界。应用与搜索列表移除“系统登记约”文案，容量来源记录与清理判断不变。重复文件、大文件、清理清单、残留预览和清理结果的逐项前置色点或色条已移除；选择、保护和处理结果的文字及操作保留。新手指引的空间步骤指向顶部“空间”入口。

使用长路径的界面样例检查主页在 768 与 1180 宽度保持并列、识别结果可读、空间指引目标正确，验证文件勾选、目录与重复文件操作。正式构建、卸载窗口模拟回归和真实 Electron IPC 回归通过。安装包已在 TV 退出时更新，最终 SHA-256 为 `729FFEF3A1146FB86771CC535FB0C79C20F8E1636A6E75B3DAC786B9EE552FA3`，更新前备份位于 `C:\Users\qsrgu\AppData\Local\Temp\TrashVoid-app.asar-backup-clean-layout-9049df8ccc234e1ead21910facc6c341.asar`。未用真实文件执行清理或卸载。

### 搜索页布局同步（已安装）

搜索页复用同一 `readable-table` 样式，整理为“名称、用途与位置 / 类型 / 占用空间 / 操作”四列，长路径与用途完整换行，容量限定说明另起一行。保留原搜索参数、类型筛选、排序、保护判断、识别、卸载与文件删除逻辑。

`verify-readable-lists.cjs` 增加搜索样例，覆盖四种窗口宽度、长文本、零字节与未知容量、参数传递、类型筛选、排序、位置操作、受保护文件、取消删除和空结果；前四页布局回归同时通过。正式构建及真实 Electron IPC 的搜索卸载入口回归通过。用户确认退出后已备份并替换安装版，安装文件与已核验候选包哈希一致，未改动用户设置或执行清理。

- 候选包：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-search-layout-b1aa8be27d7b45b189716f8799dea797\win-unpacked\resources\app.asar`
- 候选 SHA-256：`C06264DABAA17AEB2E91C4E7F240196E2A2EC8663AA4AB5FA813F8819C6FB75D`
- 已安装：`D:\Download\TrashVoid\resources\app.asar`，SHA-256 与上述候选一致。
- 更新前备份：`C:\Users\qsrgu\AppData\Local\Temp\TrashVoid-app.asar-backup-search-8c5983dd564d440494d2e314f23612ea.asar`
- 布局验证截图：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-readable-lists-XHhU5O`
- 正式构建通信验证：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-ipc-test-k8NQBO`

### 四页基础布局与文案简化

已更新现有安装版，保留绿色表头、浅色背景和原有功能。应用页由七个横向栏目整理为五组，登记日期/来源、版本/发布者分行呈现，容量与“系统登记约”等限定说明分层显示。空间目录、快速扫描、清除建议、大文件的完整路径放到名称下方；重复文件和展开后的副本表同样允许长文本自然换行。四页复用 `readable-table` 样式，增加行距和留白，不靠缩小字体或省略号隐藏信息。

验证：`node scripts/verify-readable-lists.cjs` 使用长中英文名称、无空格英文名称、长版本、用途和路径，在 768/960/1180/1440 CSS 像素宽度检查截断、列重叠、按钮越界和页面溢出；正常桌面宽度无不必要横向滚动。应用筛选、选择保留副本、打开副本位置、目录下钻和清除建议操作入口通过。覆盖空间的三个显示模式。卸载模拟流程和正式构建的真实 Electron IPC 回归通过，`pnpm build` 与 Windows x64 目录包构建通过。

- 已安装 SHA-256：`8243ED327C3C66A420199319570F97EFDF1AEFC28AF98D64BF11D0D500C407BC`
- 更新前备份：`C:\Users\qsrgu\AppData\Local\Temp\TrashVoid-app.asar-backup-layout-95d5bafe798a411f8d7b01a2b754e491.asar`
- 四页布局截图：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-readable-lists-5RFmVd`
- 正式构建通信回归截图：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-ipc-test-dafJQY`

用户确认退出后更新，核验安装文件与候选包哈希一致；未自动启动软件或执行真实卸载/清理。

### 后续文案简化（已随上述布局版本安装）

移除卸载弹窗中的“打开 TV 应用管理”按钮及其事件。原位置缺失时简述“应用可能之前已删除或移动，只是名称还留在系统列表中”；保留“可能”的限定，磁盘离线、目录仍在和无法核实仍分别说明。位置详情默认折叠，检测和卸载逻辑不变。

20 项定向测试、正式构建与真实 Electron 通信流程通过。此前因软件运行中而未替换的改动，已合并到上述布局版本。

- 候选包：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-uninstall-copy-797d24d7c34d40c5abf37e50c1422960\win-unpacked\resources\app.asar`
- 候选 SHA-256：`179A948834747FA9ADC776CB65883A13CD971822EA62827A45EA138A5488B0FD`
- 正式构建验证截图：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-ipc-test-HaE2CN`

### 已安装的通信修复版本

已更新 `D:\Download\TrashVoid\resources\app.asar`，确认用户退出软件后才替换，未改动设置。安装文件与已核验候选包的 SHA-256 一致，新增宿主/诊断模块均已入包，测试夹具未入包。

- 安装包 SHA-256：`4EA27828AA09A079A06A5FA1B62DBD761B361889092D9DAE9FBDDE948CA4B079`
- 更新前备份：`C:\Users\qsrgu\AppData\Local\Temp\TrashVoid-app.asar-backup-ipc-e01a41ce1fe5485ea210797b2ffea912.asar`
- 原错误真实复现截图：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-ipc-test-M876GX`
- 正式构建真实 IPC 验证截图：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-ipc-test-DmlJpy`
- 验证命令：`node --test --test-concurrency=1 --test-reporter=spec "electron/**/*.test.js"`、`node scripts/verify-uninstall-ipc.cjs --production`、`pnpm build`，以及 Windows x64 目录包构建和 ASAR 内容/哈希核验。

## 前轮部署记录

已更新 `D:\Download\TrashVoid\resources\app.asar`，未改动用户设置。更新时确认 TrashVoid 未运行，校验旧包和候选包后暂存替换，再次校验安装文件。候选包包含新增残留模块与 Windows 辅助脚本，不包含测试文件和已移除的迁移模块。

- 安装包 SHA-256：`75A2700E870B5B06A6B32A8C6F8BAA354408278CCAC803B8D58B643CA6C90FC8`
- 更新前备份：`C:\Users\qsrgu\AppData\Local\Temp\TrashVoid-app.asar-backup-residue-f4a808d5f53c4257bec67f60ff0e1981.asar`
- 界面验证截图：`C:\Users\qsrgu\AppData\Local\Temp\trashvoid-uninstall-ui-GGTv1Q`

此次验证包含浏览器模拟界面和本机只读登记查询，没有用真实应用执行卸载、登记删除或残留清理；没有自动启动安装版触发用户的定期任务。

## 建议的下一步

下一步优先加入可恢复的失效安装登记整理，单独说明“移除登记不等于卸载应用”，先备份完整登记，再要求用户确认；离线磁盘、权限不足和仍有程序线索时不能当作失效。需要扩大残留覆盖时，应引入可审查的应用归属证据或安装日志，不按相似名称整目录删除。批量处理放在单应用卸载与恢复稳定之后。
