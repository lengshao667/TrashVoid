# TrashVoid 界面改造交接文档（最新）

日期：2026-11-16。进度截至回收站页初版完成，最新构建标记 `20261116233335`。

## 1. 接手先读

这次用户只要求创建交接文档，**没有要求发送给 DSH 或立即切换负责人**。此前用户已明确选择“暂不交接，当前 Codex 继续应用页”，随后应用、搜索、文件识别、回收站均由当前 Codex 继续完成。DSH 交接没有成功发送，不要声称已接手、已安装 DSH 技能或已完成移交。

本文取代 `docs/codex-ui-handoff-2026-11-16.md` 中落后的页面进度；旧文档仅作历史资料。接续者若获得用户授权，应指定一个开发/交付负责人，避免两个对话同时修改、构建或装机。

- 仓库：`C:\Users\qsrgu\Documents\Codex\2026-08-21\zh-w\trashvoid-app`。
- 当前分支：`main`；读取时 HEAD 为 `01041ebeee04bcdee55342477f53f7dd4455d326`。此提交仅用于定位，**不能 reset 到它作为本次成果**。
- 当前实际工作在未提交工作区。本次读取 `git status --porcelain=v1` 有 **414 条**记录，包含其他聊天早已有的更改、删除与新增；不是本次 UI 改造的独占差异。
- 本轮没有 commit/push、没有装机、没有真实删除/清空回收站，也没有覆盖用户配置和资料。
- 最新 `pnpm build` 通过。`dist/source-version.json`：`sourceVersion=e06f087b519cd3a07f55071664eab05ec250fc92b63a3ff4714729322ca68481`，`buildId=20261116233335`，`version=0.1.0`。安装版不能当作当前源码验收结果。
- 先读项目 `AGENTS.md`、`DESIGN.md`、`unslop.palette.json`、`unslop.style.json`，再检查当前代码。不得清理/重置整仓，或把其他人的改动覆盖掉。

## 2. 用户已确认的设计方向

用户认为旧版功能和说明过多、页面阅读负担重，希望以真实数据图或贴合功能的轻动效突出主要任务。**精简不等于删功能**，原核心按钮、筛选、确认、取消、分页、保护与错误反馈要保留。

- 白色、浅灰、深蓝 `#002FA7`，不偏离原软件主体颜色。
- 左侧导航位置不变，改为浮动面板；圆角 **12px**，柔和投影 `rgba(31,56,103,.16)`。
- 常驻日常清理、空间、磁盘监管、应用；工具展开后放搜索、文件识别、回收站、更多、卸载残留。设置独立在底部。新手指引期间展开工具以保证目标可见。
- 吉祥物已放大，导航选项间距已拉开，不要改回拥挤堆叠。
- 各页按用途采用不同布局，不统一套圆环或仪表盘。
- 页面主体控制在侧栏的上下边界内，长内容在内部滚动或展开/收起。窄窗口需要重排，不能靠截断隐藏按钮。
- 用户要求**一个个页面改**。日常清理与空间已经认可，当前不要自行翻新它们；新一页应保留完整能力并展示实际预览。

## 3. 每页当前状态

### 日常清理：已认可

- 左边文件归集轻动效及真实已选容量，右边清理清单。
- 清单已整体上移；短清单/长清单采用不同上移量，避免长列表盖住状态。
- 清单限高滚动，标题/重新审查与底部清理操作保留可见；项目多时行距适当收紧。
- 用途与建议按需展开；“需确认”“建议保留”等必要状态保留。
- 原清理确认、回收站/直接删除条件、忽略项、位置、过期结果、进度与取消均保留。

### 空间：用户明确“空间先这样”

- 使用专用 `SpaceMap.vue`，图块可通过鼠标/键盘进入目录或选中文件；右侧清单颜色与图对应。
- **圆图是右侧当前页项目的逻辑文件大小组成，不是整盘实际占用，也不保证覆盖整个文件夹的所有分页。**前六项独立，其余合并；翻页、进入文件夹后图会更新。
- 上方独立容量条才表示 Windows 磁盘已用与剩余。文件大小、物理占用、可释放空间不等同。
- 已删除目录树、统计详情面板及图下重复目录。不要恢复它们。
- 已删除“上一级”和图中的“返回根目录”按钮。路径本身是导航：`C: › 下载 › 安装包`，点 C: 回根列表，点下载回下载，点右侧文件夹进入。多层祖先返回保留之前的页面状态。只扫描文件夹时根路径显示该范围名称，不冒充整盘。
- 重新统计在图下方，重复文件/大文件在清单旁，导出在清单底部。图和上下内容间距已加大，减少底部空白。
- 统计范围、部分结果和未读数量保留；技术明细仍由原报告导出代码提供。

### 磁盘监管：折线与高度约束已完成

- 左侧所选时间段的已确认增长、日期待确认的增长提示、上次检查时间；右侧蓝色容量折线。
- 横轴实际检查时间，纵轴磁盘已用容量。通过旧数据库 `checks.used_after` 读取真实记录，未伪造历史，也没有因此重扫磁盘。
- `monitorReport` 追加 `history: [{at, usedBytes}]` 与 `historyTruncated`。null 容量保留为断点；仅一条记录显示点；最多最近512次，截断时提示。时间筛选生效。
- 去掉清单上方“日期已明确”的标题及重复说明；保留日期待确认分组、部分结果、未核实位置、错误等必要信息。
- 图下筛选与清单上移。时间/增长下限/检查/停止集中在清单上方，长清单独立滚动、文件夹明细可收起；检查详情展开也限高。
- 监管主体不超侧栏边界；三种窗口尺寸及详情展开状态已验证。

### 应用：已完成初版与“初始不选中”调整

- 左清单、右详情，不再把用途/版本等详情插入清单行。
- **初始全宽列表，不默认选第一项**。点击才显示详情；收起或筛选掉当前选择时恢复全宽，不自动跳选其他应用。
- 候选程序处于折叠状态时，不会偷偷在详情中选中它。
- 保留搜索、磁盘/用途筛选、用途分组、排序、刷新、图标回退、未知/部分大小说明、位置、分析、卸载及卸载残留。
- 页面不超侧栏，列表和详情内部滚动；窄窗口上下排列。

### 搜索：已完成，搜索详情已去掉

- 搜索栏下整合结果类型、排序、文件/应用大小阈值、不限大小。数字输入改成右侧步进按钮，避免把 `100.00` 等值挤掉。
- 初始全宽结果列表，点击结果才展开右侧预览；分组折叠、展开更多和分页保留。
- 有预览时仍采用紧凑行，而不是每个结果强制拆成多行。范围改变、结果替换或筛选排除选中项时清空预览。
- 用户明确要求去掉“搜索详情”，已删除面板。必要的停止/时限/结果上限/未读/应用大小不完整提示直接显示，名称匹配但低于阈值的数量保持简短提示。
- 原位置、识别、应用卸载、移入回收站、受保护项目禁用、日常清理跳转等操作与令牌检查保留；预览不新增删除入口。

### 文件识别：已完成初版

- 初始显示文件图形、路径输入、选择文件/文件夹入口；识别后左边保留输入，右边显示名称、大小、用途、删除影响、建议和操作。
- 在窄窗口上下排列；结果内部滚动，主体不超侧栏。
- 新布局仅通过 `FileInspector` 的 `workspace` 属性在识别页启用，其他复用该组件的上下文保留原布局。
- 原本地识别、取消识别、文件夹完整统计及部分/未读提示、取消统计、位置、回收站保护、AI授权与解释流程保留。没有把页面改造成默认外部 AI 请求。

### 回收站：最新完成的页面，等待用户反馈

- 左侧可恢复内容的项数、文件大小及“打开回收站”；右侧保留天数、符合条件的旧项目大小/数量、年龄比例及永久删除入口。
- 7/30/60天选项保留，默认30天。只处理超过期限且预览已核实的项目，不是清空所有内容。
- 文件大小不是释放空间承诺；真实删除后的空间回执仍使用 `DiskSpaceChange`。
- 永久删除确认、取消、较新项目保留、令牌过期、无符合项目时禁用、进度、统计不完整及失效索引说明保留。
- 原接口只提供汇总，此页没有新增逐文件恢复功能；找回具体文件仍打开 Windows 回收站。
- 验证只操作隔离测试数据并取消永久删除确认，未清空用户回收站。

### 尚未逐页专项改造

更多、卸载残留、设置还没有像上述页面这样逐页重新设计；仅共享样式、导航基础适配和已有业务流程。下一页由用户指定，不要擅自声称全部页面已完成视觉验收。

## 4. 主要代码与资料

| 范围 | 文件 |
|---|---|
| 公共外框/导航 | `src/App.vue`、`src/styles.css`、`src/components/WorkspaceNav.vue` |
| 清理 | `src/views/DashboardView.vue`、`src/components/FeatureGraphic.vue` |
| 空间 | `src/views/SpaceView.vue`、`src/components/SpaceMap.vue` |
| 监管 | `src/views/DiskMonitorView.vue`、`src/components/MonitorTrend.vue` |
| 监管历史查询 | `electron/disk-monitor-store.js`、`electron/disk-monitor-history.test.js` |
| 应用/回收站/大文件外框 | `src/views/AdvancedView.vue`、`src/components/ApplicationManager.vue` |
| 搜索 | `src/views/SearchView.vue` |
| 文件识别 | `src/views/FileIdentifyView.vue`、`src/components/FileInspector.vue` |
| 设计约定 | `DESIGN.md`、`unslop.palette.json`、`unslop.style.json` |
| 导航测试适配 | `scripts/fixtures/workspace-nav.cjs` 及引用它的已有验证脚本 |

`MonitorGrowth.vue` 是上一轮增长排名图，当前监管不用；`FeatureGraphic.vue` 也有早期分布/增长分支，不要据此把当前折线改回旧设计。早期 HTML 比较稿只是设计探索，**以最新源码、DESIGN.md 和截图为准**。

## 5. 技能

Codex 已安装完整技能目录：

- `C:\Users\qsrgu\.codex\skills\unslop\SKILL.md`，来源 https://github.com/SalvatoreCampagnese/unslop-skill 。
- `C:\Users\qsrgu\.codex\skills\design-system\SKILL.md`，来源 https://github.com/anthropics/knowledge-work-plugins/tree/main/design/skills/design-system 。

用户默认还要求 Grill Me（`grill-me/SKILL.md` 与 `grilling/SKILL.md`）、Ponytail full；开发用 professional-software-development、karpathy-guidelines；token-efficiency；范围控制时用 stop-that-shit。路径均在 `C:\Users\qsrgu\.codex\skills` 下。已决定的布局不要反复确认。

如将来由 DSH 接手，先核对 DSH 自己真实的技能发现/安装目录；如果可以直接读取上述目录，不必重复下载。不要宣称这些技能已在 DSH 安装成功。不要覆盖已有定制技能。操作桌面前读取 agent-desktop / agent-desktop-windows 并遵守当前工具限制。

用户已确认的配色、浮动面板、阴影与圆角优先于技能默认审美。当前没有经验证的 Guard/hooks 强制约束，不能宣称已安装运行时拦截。

## 6. 已运行的验证

### 最新界面专项

`node build/codex-layout-check.cjs` 最新通过，记录见 `build/codex-layout-check.json`，`pageErrors=[]`。

- 原事件/数据绑定多重集核对：255处保留。最初259处中4个目录树专用绑定按用户要求退役，已有路径导航及多层返回替代测试；**不是255个按钮，更不等于真实环境所有功能已完整验收**。
- 原导航入口、清理确认与取消、24行滚动/末项可达。
- 空间图键盘进入、多层祖先返回、点文件选中、容量条及四个主要操作入口。
- 监管折线数据点、时间筛选、增长下限保存、检查/停止、无“日期已明确”标题；详情展开时仍在侧栏边界内。
- 应用初始全宽、切换/收起、筛选清空选择、30项滚动。
- 搜索大小条件、类型/排序、停止与部分结果提示、预览开关。
- 识别文件/文件夹、完整统计的部分结果提示、保护项禁用、取消识别。
- 回收站默认保留天数、系统入口调用、确认取消不删除、无旧项目时禁用。
- 相关页面覆盖1360×900、1024×700、800×600等尺寸。

### 其他已通过检查

- `node scripts/verify-product-ui.cjs`：本地用途/AI身份一致性、保护项、两个窗口尺寸、无配置正文泄露、失败反馈等；没有实际请求外部模型。
- `node scripts/verify-uninstall-flow.cjs`：确认前不执行、取消不卸载/不清理、结果刷新、残留选择及保护、进度忙碌防护、重载后恢复记录、恢复确认、窄窗口、应用/搜索入口。全部使用隔离测试数据。
- `node scripts/verify-search-groups.cjs`：分组、同名路径、应用与文件大小口径、折叠、展开更多、分页、祖先匹配、提交词稳定、紧凑状态与直接部分结果提示。
- `node scripts/verify-guide-capacity.cjs`：指引、窄窗口、首次统计、目录展开、返回页面保留结果；后续主要是其他页改造，空间代码未重写。
- `node --test electron/disk-monitor-history.test.js`：历史顺序、null缺失、512条上限、报告查询不改记录。
- `node --test electron/disk-monitor-window.test.js electron/disk-monitor.test.js`：23项通过，含时间窗口、分页、未读、取消回滚、日期归属等。
- `node --test electron/ui-headings.test.js electron/safe-recycle.test.js`：最新7项通过。
- `pnpm build`：最新通过；现存 Rollup 对第三方库注释的提示不影响此次构建完成。

没有执行完整发布/装机验收，也没有把专项模拟当作真实用户磁盘、外部模型、真实卸载或永久删除的证明。已有验证脚本针对新导航会先展开“工具”，针对新布局调整定位；不能删掉原业务安全断言来追求绿灯。

部分 `build/codex-*` 文件受 `.gitignore` 忽略。若换机器/检出，不要以为单靠 git diff 就能拿到验证脚本、基线JSON和截图；在授权范围内另行复制这些本任务资料。

## 7. 预览截图（均为测试数据）

位于仓库 `build/`：

- `codex-layout-daily.png`、`codex-layout-list-scroll.png`
- `codex-space-breadcrumb-preview.png`（多层路径导航）
- `codex-layout-monitor.png`
- `codex-layout-apps-initial.png`（未选中，全宽）与 `codex-layout-apps.png`（选中，右详情）
- `codex-layout-search.png`
- `codex-layout-identify-initial.png` 与 `codex-layout-identify.png`
- `codex-layout-recycle.png`

`build/codex-space-preview.cjs` 现在直接加载真实源码和隔离示例数据生成截图，不再把早期变体当正式页面。界面截图中的数字、文件名与路径不能当用户真实盘内容。

## 8. 后续工作与交付边界

1. 先核对本文件状态、当前差异与最新截图，明确用户这次要求；目前仅回收站初版之后等待反馈，**下一页未指定**。
2. 保持逐页处理，优先在现有能力上调整排布、留白和说明层级，不重写扫描/删除业务，不添加没有数据来源的图表。
3. 所有文件大小、实际占用、可释放空间保持准确区分；空数据、不完整、旧记录、未核实项目不能伪装成完整结果。
4. 不自动扫描真实 C:、清理文件、清空回收站、强制关闭软件，不改用户配置和资料，不 commit/push。
5. 用户明确说“更新/装机”后，读取当前 `AGENTS.md` 并使用唯一交付入口：`pnpm deliver --install-dir "D:\Download\TrashVoid"`。不得手动复制ASAR或绕过入口。软件运行时按既有退出/恢复交付约定处理，不强制结束进程。需要保留最新及一个完整前版。
6. 交付/移交只有一个负责人。本文的创建本身不代表交付授权、DSH已接手或当前源码已安装。

## 9. 核心源码指纹（创建文档时）

以下用于接手时识别是否又有并行修改，不用于证明整个脏工作区已验收：

| 文件 | SHA256 |
|---|---|
| src/components/WorkspaceNav.vue | 3cc42819e6c68416614a9cfc2e3650f7273270a06c23cd45266422b4764e3b80 |
| src/views/DashboardView.vue | 110380ebc2bb181a425ca07fccadd03506343572c9b21838b84b2b33acdcb56e |
| src/views/SpaceView.vue | 5bfb67ad63085c8ff0ba46418fe90df039dbb8d5f0955608e70378e2ce46cb1c |
| src/components/SpaceMap.vue | 99e7350b62d5d4a4cce02116c70ffa488964b760dad6fc0ae46f03fbbd95fb4b |
| src/views/DiskMonitorView.vue | 3510d2786ecf38850f30ddd3b602b5dd0f06554aa6fc0fc523c67278e6b4e5d1 |
| src/components/MonitorTrend.vue | ebda168eedbde011edb9d1018c49864802205e3237c336f0e2399f5d7fda3372 |
| src/components/ApplicationManager.vue | d4e0842c53d23aab20d99db5605be72b981e4cf72e028d62ccfb814c959566d6 |
| src/views/SearchView.vue | a4c671332b730ab28fb856cd2ef027e994ab6f2e6674215807012e5e74dd2b90 |
| src/views/FileIdentifyView.vue | 455ef3df458c104659c934694847c2792973e43ed348fa9de8868b7ec0cd0efb |
| src/components/FileInspector.vue | 5c3c263f1afda8f6a610835637f857105e00778eca121506558547c38d5e769d |
| src/views/AdvancedView.vue | f1bd7e39493489b7afa333620fdedfd4bffe7d0aab607a3521d29655897e0ca2 |
| electron/disk-monitor-store.js | 7e2ae86069fc11a22dfbb216615b455b3c99e07cc35b6d8b6efe20a7cedb5fdb |
| electron/disk-monitor-history.test.js | e35607ce071243c0f7c707aaa54c5394badd1db52243de7fcf380f9922293d4f |
