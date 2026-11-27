# 日常清理规则补足：CBS 与 Windows 错误报告

本轮范围是内置日常清理规则，不是增加通用注册表清理，不解除 Temp 中程序、配置、数据库或个人文件的保护。不自动安装、不推送 GitHub，不对真实诊断文件执行删除。

## 修改

- 内置规则从 62 条增至 63 条，新增 `windows.cbs-history`。只匹配 Windows Logs/CBS 目录中的历史 CbsPersist 日志和压缩副本，至少保留最近 168 小时。CBS.log、FilterList.log、其他文件、相邻目录和更深的子目录不处理。属于需确认项目，更新/修复进程或 TrustedInstaller 服务正在运行、状态未知时不执行清理，不主动停止进程或服务。
- `windows.wer-report-archive` 从 revision 1 更新到 2。只在已知类型的归档报告子目录里匹配 Report.wer、dmp、mdmp、hdmp，保留 720 小时，不处理 ReportQueue、个人目录或更深的子目录。增加错误报告进程与 WerSvc 服务的空闲检查。
- 只给上述精确路径和文件类型增加用途解释。普通压缩包、程序、个人文件和未知系统数据不获得例外；文件夹本身不能因同名而被解释为可清理的日志文件。
- 修复既有不一致：delete-matches 的规则样本只匹配直接子文件，实际遍历却会按文件名匹配更深的后代。现在普通扫描、统一索引扫描、选择数据及删除前复核都携带并检查相同的层级限制。两级匹配只开放给经过限制的 WER 报告目录，不是通用递归删除开关。
- 语义检查明确保留 system-data。无法具体识别为已审核诊断内容的系统数据，不能仅因命中 caution 目录规则就进入清理集合。

## 本机只读观察

2026-10-19 核对 C:/Windows/Logs/CBS：3 个普通文件，其中一份 CbsPersist 历史 log 约 340 MB，但修改时间未满一周。因此新规则列出 0 项，统计为 1 项未到保留期、2 项名称不匹配。这不代表找不到该日志，也不是可立即释放的空间。

ProgramData 的 WER/ReportArchive 中有 9 个无法读取的位置。本轮未请求额外管理员权限，扫描报告保留 unreadable 和 partial 信息，没有把它们算作空目录，也不声称此处完成全权限核验。

只读取名称、时间、大小及目录属性，没有读取这些真实日志或错误报告的正文，没有删除或改写它们。规则来源页面用于核对文件用途和路径，7 天/30 天是 TV 的保守保留策略，不是微软承诺的通用安全删除期限。

## 验证方式

新增 `electron/cleanup-diagnostic-rules.test.js`：精确角色、伪装与相邻路径、嵌套层级、文件名限制、年龄、普通/索引两种扫描、默认不选中、确认、进程/服务状态、清理前变新、忽略路径。测试文件都是独立临时样本，清理执行使用 mock 回收回调，不移动真实诊断文件。

全量回归首次将测试临时目录放入项目所在 Documents 中，触发现有个人目录保护。保留该失败日志，改到专属系统临时目录重跑，不放宽保护来适应测试。

第二次全量回归 701/702 通过，剩余一项识别测试受祖先临时目录名中的 TrashVoid 软件名称线索干扰。改用中性目录名后该组 11 项单独通过，随后在同一中性环境重新完整运行：702/702 通过，失败、跳过和取消均为 0。没有修改识别逻辑或放宽保护以掩盖这两类测试环境问题。

最终成功日志：`.trashvoid-private/rule-qa-9a4c93ebe73b42d782dd5a572ddf2eeb/backend.log`。`pnpm build` 成功，保留既有依赖注释和大资源块警告。没有运行本轮完整 42 环节交付矩阵，没有生成新安装包或更新桌面安装版。

本轮三个隔离测试 scratch 目录已在各自进程退出、确认无路径引用和文件占用后移入回收站，日志保留。没有永久删除或清空回收站。结果记录：`.trashvoid-private/rule-qa-retirement-2026-10-19.json`。安装版 app.asar 仍为 SHA256 `66cbaf20fdc9222c2cedb56673547fe007ef39ebb34f662985d55a2ae2c1485b`。

## 主要依据

- Microsoft Learn，CBS 当前与归档日志位置：<https://learn.microsoft.com/en-us/troubleshoot/azure/virtual-machines/windows/troubleshoot-cbs-component-store-corruption-azure-vm>
- Microsoft Learn，错误报告归档与等待上报队列：<https://learn.microsoft.com/en-us/windows-server/failover-clustering/troubleshooting-using-wer-reports>
