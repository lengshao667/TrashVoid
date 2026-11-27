# Codex 同步包：重复文件 / 大文件扫描慢（2026-11-15）

## 现状（已完成并装机）

- 安装目录：`D:\Download\TrashVoid`，当前归档哈希 `48b734aaee0ad101eed875c2501fe7e0342ff9d7676456a9d08d9d7074a1fc03`（上一版在 `D:\Download\TrashVoid.previous`）。
- `pnpm test`：1135 项 / 1134 通过 / 0 失败 / 1 跳过；`pnpm build` 通过；`node scripts/verify-readable-lists.cjs` 15 项全过。
- 工作区有大量未提交改动（`git status` 约 400 项），**不要提交、不要推送**。
- 最近一次改动（`electron/main.js`、`electron/preload.js`、`src/views/AdvancedView.vue`、`src/data/onboarding.mjs`、`src/views/DashboardView.vue`）：
  - 重复文件扫描会把进度推给界面：`trashvoid:analysis-progress`（`feature: 'duplicates'`），界面显示 `已用时 N 秒 · 已读取 X 个文件` / `已比对 X 个 · 正在核对 Y 个候选`。
  - 重复文件 / 大文件页面改成空间页样式，并有“返回空间”按钮。

## 用户诉求

“重复文件和大文件扫描太慢了，是不是和现在空间扫描的方法不一样。你现在可以让 codex 和你一起工作，最后你来验收。”

## 我的初步定位（供参考，不要照抄结论，请独立验证）

- `electron/main.js`：
  - 搜索（line 609）：`unifiedIndex.run({ label: '搜索', …, reuse: true }, …)` —— 复用已有扫描记录，秒开。
  - 空间统计（line 454）：`unifiedIndex.run({ label: '空间统计', …, onProgress: sendProgress }, …)`。
  - **大文件（line 924）与重复文件（line 939）都没有 `reuse: true`** → 每次都会重新索引整盘（C: 约 90–100 万文件，实测第一阶段 34 秒只读到 26 万文件）。
- 重复文件第二阶段：`electron/indexed-duplicates.js` 用 `hashBatch` 采样+全量哈希候选（`SAMPLE_MIN_BYTES`、`HASH_CONCURRENCY`）。
- 大文件第二阶段：`electron/large-file-manager.js` → `findLargeFiles`，内部没有进度回调。

## 你的任务（只做这些，避免与主线的代码改动冲突）

1. **只写新文件**，路径限定在 `build/` 与 `docs/` 下，命名带前缀 `codex-`，例如：
   - `build/codex-bench-scans.cjs`：用 Node 直接调用 `electron/unified-index.js`（或它导出的运行时）分别测：
     - 带 `reuse: true` 与不带时的耗时；
     - `findIndexedDuplicates`（`electron/indexed-duplicates.js`）在已有索引上的耗时与 `onProgress` 序列；
     - `findLargeFiles`（`electron/large-file-manager.js` 的 `find`）在已有索引上的耗时。
   - 结果写 `docs/codex-scan-bench.md`（单位：秒，注明 warm/cold、是否提权、被测盘符）。
2. **不要修改** `electron/`、`src/`、`scripts/`、`package.json`、`docs/` 之外的既有文件；不要 `git commit` / `git push` / `pnpm deliver`。
3. 允许跑只读命令（`node build/…`、`pnpm test` 可按需跑单项）。**不要**删除或移动真实用户文件，不要清空回收站。
4. 输出结论时请回答三个问题：
   - 重复文件/大文件慢，主因是不是“没复用扫描记录、每次重扫”？
   - 如果改成 `reuse: true`，warm 情况下两者各需要多久？
   - 复用后是否有正确性风险（记录过期、文件已变）？现有代码里 `unified-runtime` / `unified-index` 的失效判断是什么？

## 验收（我负责）

我会基于你的测量做代码改动（`reuse: true` + 进度），跑 `pnpm test`、装机，再用真机对比三个页面的耗时，并把结论回报用户。
