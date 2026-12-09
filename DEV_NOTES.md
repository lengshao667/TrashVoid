# TrashVoid 开发备忘与关键决策（DEV_NOTES）

> 用于新对话或上下文压缩（`/compact`）后快速无缝衔接。只记录已落地的架构基线、产品铁律、交付命令与关键踩坑点。

---

## 1. 环境与交付路径

- **源码仓库**：`C:\Users\qsrgu\Documents\Codex\2026-08-21\zh-w\trashvoid-app`
- **远端仓库**：`https://github.com/lengshao667/TrashVoid.git`
- **本机安装版目录**：`D:\Download\TrashVoid`（运行前需先退出 `TrashVoid.exe` 含托盘，否则无法覆盖）
- **本机用户数据目录**：`%APPDATA%\trashvoid-app`（`scoped-records`、`derived-cache`、`scan-settings.json` 等）
- **全量验收 + 覆盖安装命令**：
  ```powershell
  node scripts/deliver.cjs --install-dir "D:\Download\TrashVoid"
  # 若因 TrashVoid 正在运行而暂停替换，退出后执行续传：
  node scripts/deliver.cjs --resume --install-dir "D:\Download\TrashVoid"
  ```
- **重编 C# 原生扫描/存储探测程序集**：
  ```powershell
  node scripts/build-native-assembly.cjs
  node scripts/build-storage-probe.cjs   # 若修改 electron/file-storage-state.js 内嵌 C#
  ```
- **GitHub Actions 自动发布**（`.github/workflows/release.yml`）：
  - 推送 `v*` 标签且与 `package.json` 的 `version` 一致时自动触发 Windows NSIS 打包与 Release 发布。
  - **关键约束**：CI 上必须使用 `node --test --test-concurrency=1 "electron/**/*.test.js"`，无并发限制的 `pnpm test` 会拖垮 4 核托管机导致失联。

---

## 2. 核心架构与性能基线（已实测落地）

- **NTFS `$MFT` 极速扫描默认生效**：
  - `electron/scan-settings.js` 默认 `elevated: true`，由一次性注册的计划任务 `\TrashVoid Fast Scan`（`RunLevel Highest`）以无 UAC 弹窗方式执行 `TrashVoid.exe --tv-mft-job-default`。
  - 全盘（如 `C:\`）扫描在 `electron/scoped-index-scan.js` 自动走 `windows-mft-fast-scan`，百万级文件全盘建索引约 **24 秒**（原目录遍历 89–104 秒）。
- **空间分析持久化缓存**（`electron/capacity-cache.js` / `capacity-worker.js`）：
  - 预排序目录树缓存在 `%APPDATA%\trashvoid-app\derived-cache`，按快照身份（`dev/ino/birthtimeNs/mtimeNs/size/dataVersion`）校验；「开始统计」传 `reuse: true`（热读约 `346 ms`，展开子目录约 `4 ms`），「重新统计」传 `reuse: false`。
- **全盘搜索 FTS5 Trigram 索引**（`electron/search-fts-cache.js` / `search-fts-worker.js`）：
  - 针对 ≥50,000 文件快照后台构建 `fts_files` + `fts_folders` + `folder_edges`，通过递归 CTE 查询（典型全盘查询 `6–182 ms`）。
- **重复文件百倍加速**（`electron/indexed-duplicates-worker.js` / `duplicate-hash-cache.js`）：
  - 整盘默认下限 `512 KB`，`sample` 阶段跳过冗余后置校验，SQL 用覆盖索引临时表 `temp.raw_cands` 过滤硬链接，持久化内容哈希缓存仅用于加速筛选，**真正删除前 (`executeIndexedGroup`) 绝不跳过实时核验**。
- **存储探测批处理**（`electron/file-storage-state.js`）：
  - `TvStorageAttributeProbe.Read` 内置单次调用级 `ConcurrentDictionary` 祖先目录与 `DriveInfo` 去重；`validateFileSnapshotsBatch` 走 `inspectStoragePaths`（每批 128 路径/IPC）。
- **大文件实时存在性核验**（`electron/large-file-manager.js`）：
  - 仅在 `fs.lstat` 明确返回 `ENOENT`/`ENOTDIR` 时过滤已失效条目，并异步通知 `unifiedIndex.scheduleMissing` 清理过期索引。

---

## 3. 已定型的产品与 UI 原则

- **文件识别（`AssistantRecognition.vue` / `assistant-recognition.js`）**：
  - 固定三段式结论：**这是什么 / 删了会怎样 / 处理建议**（已移除「判断依据」）。
  - 弹窗头部必须显示真实大小或 `含 X 个子目录`（不可显示 `0 B · 当前层`）。
  - `AssistantRecognition.vue` 通过字符串 `targetKey` 监听目标切换，确保文件夹完整统计完成更新 `item` 时不会打断/重跑下方的 AI 识别。
- **受保护文件操作菜单**（`AdvancedView.vue` / `SearchView.vue`）：
  - 不可删除文件只保留「位置」「识别」等有效操作，**不显示置灰的「删除（移入回收站）」与「系统保护 / 先确认用途」标签**。
- **回收站页面**（`AdvancedView.vue`）：
  - 左侧摘要区无边框留白，右侧拆分为「保留近期内容 + 统计配额卡片」与「永久删除旧项目操作卡片」；警示文案需保留 `永久删除后不能从回收站恢复`（`electron/ui-headings.test.js` 强校验）。
- **搜索页**（`SearchView.vue`）：
  - `.workspace-panel` 预留 `margin-inline: -6px; padding-inline: 6px` 避免左侧焦点环裁切；空状态框 `.workspace-empty` 撑满高度与右侧边距，底部与左侧栏下边缘齐平。
- **新手指引**（`src/data/onboarding.mjs`）：
  - 12 步文案与当前 UI 一致（文件识别对应「看用途和处理建议」）。

---

## 4. 关键踩坑记录（勿再踩）

1. **`GetVolumeInformationW` 缓冲区传参 bug**（`electron/native-index-reader.cs`）：
   - 传入非空 `StringBuilder` 加 `0` 长度会返回 `ERROR_MORE_DATA (234)` 导致 `$MFT` 静默回退目录遍历；必须传 `null, 0`。
2. **NTFS 原始 `$STANDARD_INFORMATION` 位掩码差异**（`electron/native-index-reader.cs`）：
   - 原始记录中的 `0x00040000` 是 `FILE_ATTRIBUTE_EA`（Defender/代码完整性扩展属性），不是 Win32 的云盘占位 `FILE_ATTRIBUTE_RECALL_ON_OPEN`；需在 `$MFT` 路径剥离该位并放行本地 WOF 压缩文件（`0x80000017`）。
3. **Electron 打包 `app.asar` 与独立验证**：
   - `deliver.cjs` 默认包含 `42` 项全量校验；修改前端/后端后务必以 `node scripts/deliver.cjs --install-dir "D:\Download\TrashVoid"` 覆盖安装后再在实机验证。
