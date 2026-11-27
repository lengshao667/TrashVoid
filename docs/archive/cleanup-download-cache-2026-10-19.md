# 第二批规则补足：pip 下载缓存与 DISM 历史日志

本轮在前一批 CBS/WER 修改基础上，将内置规则从 63 条增至 65 条。没有安装更新、提交/推送 GitHub、删除真实缓存或日志、启动清理命令、停止进程/服务或请求额外管理员权限。

## pip 下载缓存

- 新规则 `pip.http-cache` 只覆盖 Windows 默认 `%LOCALAPPDATA%/pip/Cache/http-v2`，不处理 Python 安装目录、虚拟环境、项目、wheels、selfcheck、旧 http 或自定义 PIP_CACHE_DIR。
- 不对 Cache 根目录做整夹删除。新增明确的 `pip-http-v2` 文件布局约束：五层单字符十六进制子目录、56 字符十六进制文件名，前五个字符必须与目录一致，只接受无后缀元数据和 `.body` 下载内容。锁文件、临时写入文件、普通日志、个人文件或未来未知布局均排除。
- 同一布局检查用于规则正反样本、普通扫描、索引扫描、选择数据和清理前复核。用途解释也按同一结构识别，默认路径以外不会仅凭 body 后缀给出缓存结论。
- 风险为 caution，保留最近 168 小时，检测到常见 Python/pip 进程运行或无法确认进程状态时不执行。不是默认勾选项，需要用户明确确认。
- 清理不卸载已经安装的软件包，但可能失去可复用的下载副本。之后安装可能需要联网重新下载，有离线安装需求时应保留。只剩缓存元数据或只剩内容时，pip 的 SafeFileCache 会将不完整条目视为缓存未命中；本轮不改写元数据或尝试恢复原始下载链接。
- 官方说明内部目录结构可能改变，因此这里仅支持已核对布局，不承诺自动适配所有未来 pip 版本，不把文件名散列当作已验证文件内容的证据。

## DISM 历史日志

- 新规则 `windows.dism-history` 只匹配 `%WINDIR%/Logs/DISM/dism.log.bak`，不匹配当前 dism.log、任意 bak 文件、相邻目录或更深的子目录。
- 至少保留 168 小时，归入需确认项。修复进程或 TrustedInstaller 服务运行、状态未知时不执行，不主动停止它们。
- 精确位置的 bak 被解释为旧修复日志，不是泛化放开所有备份文件。支持已配置的 Windows 根目录；不会仅凭任意目录中出现 Windows/Logs/DISM 字样就建立例外。

## 本机只读证据

- 修改前：本机 pip http-v2 内有 1,660 个普通文件，逻辑大小 2,260,817,115 字节；当前内置规则中没有 pip HTTP 规则，示例 `.body` 的本地解释为 unknown，语义复核保留。
- 修改后同轮只读观察：1,645 个条目通过布局、年龄与基础用途复核，合计 2,213,807,211 字节（约 2.06 GiB）；15 个未满一周的条目被保留。候选不等于用户已选择、实际删除权限核验通过或保证可释放空间，真实删除为 0。
- 本机 DISM 目录只发现当前 dism.log，没有 dism.log.bak，因此新规则候选为 0，当前日志被名称限制排除。旧 bak 行为通过合成测试和官方命名依据验证，不声称在本机发现或删除过这种旧文件。
- Steam htmlcache 根目录有个人浏览器数据库等混合内容，本轮没有将这个根目录加入整夹清理。
- 只核对名称、目录结构、大小和修改时间，没有读取用户缓存或日志正文，没有尝试执行下载内容或 Python/pip。

## 验证

新增 `electron/cleanup-download-cache.test.js`，覆盖布局与目录前缀、非法规则声明、相邻目录、具体用途、普通/索引扫描一致性、默认不选中、确认、进程和服务状态、忽略、链接与变新。仅使用独立临时样本，执行回收为 mock，不删除真实缓存。

追加一项保留期缺失/非法值测试，修复新缓存布局、两级 WER 报告、系统转储这三类受限规则的校验边界：缺失字段、null、NaN、Infinity、0 或数字字符串均不能绕过最低保留期。修正前复现了缺失 minAgeHours 会被接受的问题，修正后专项通过。

最终源码的全部后台回归 710/710 通过，失败、跳过、取消均为 0。日志：`.trashvoid-private/cache-rule-final-5703bf6cc5b2483a93202c462076a5ce/backend.log`。`pnpm build` 成功，只有既有依赖注释及大资源块提示。修正保留期之前的 709 项通过记录仅作过程证据，不作为最终结果。

本轮两个自建 QA 临时目录已经在测试进程退出、无路径引用和占用后移入回收站，日志保留，没有清空回收站。结果见 `.trashvoid-private/cache-rule-qa-retirement-2026-10-19.json`。当前桌面版归档校验值仍为 `66cbaf20fdc9222c2cedb56673547fe007ef39ebb34f662985d55a2ae2c1485b`，没有更新桌面版，没有运行本轮 42 环节完整交付矩阵。

兼容边界：fileLayout 是新增引擎约束，应随完整程序一起交付，不能单独把依赖该约束的规则包发给不支持它的旧程序。本轮没有生成、签名或发布独立规则包。

## 主要依据

- pip 官方缓存文档，默认位置、http-v2 与内部结构变动提醒：<https://pip.pypa.io/en/stable/topics/caching/>
- pip 官方 CacheControl 文件布局实现，散列与五级目录、body 文件：<https://github.com/pypa/pip/blob/main/src/pip/_vendor/cachecontrol/caches/file_cache.py>
- 本机配套运行环境的 pip SafeFileCache 源码核对了元数据与 body 配对、缺失时回退为缓存未命中的行为。只参考布局事实，没有复制第三方实现代码。
- Microsoft Learn，DISM 当前日志与 bak 历史日志：<https://learn.microsoft.com/en-us/windows-hardware/manufacture/desktop/deployment-image-servicing-and-management--dism--best-practices?view=windows-11>
