# 记录新鲜度实测（2026-11-07）

目标里的两条要求——“已删除的文件不能再出现”“旧记录要安全淘汰”——这次用真实代码路径（不是测试替身）跑了一遍。

## 场景一：删除后不重现、新增后能出现

用临时目录建索引（`createUnifiedIndex({ directory })` + `ensure(root)`），再直接读索引文件（`indexReader(filename)`）：

| 步骤 | 索引里的文件 |
| --- | --- |
| 首次扫描（a/b/c 三个文件） | `a.txt, b.txt, c.txt` |
| 删除 `b.txt` 并调用 `index.forgetMissing(b.txt)` | `a.txt, c.txt` |
| 新增 `d.txt` 并 `ensure(root, { refresh: true })` | `a.txt, c.txt, d.txt`，`state.files = 3` |

结论：删除立即从记录里消失；刷新只补新增，不会把已删的 `b.txt` 带回来。

## 场景二：旧快照被淘汰，当前快照绝不误删

| 步骤 | 结果 |
| --- | --- |
| 首次扫描后的 `.sqlite` 文件数 | 1 |
| 改变目录后 `refresh` 生成的新快照 | 文件名与旧的不同（`current differs true`） |
| 等 2.5 秒（淘汰定时器窗口）后再看 | 仍只有 1 个，且正是当前快照（`keeps current true`） |

结论：`retire()` 只清理被取代的旧快照，当前代际始终保持存在。

## 与单元测试的关系

`electron/unified-index.test.js` 里已有三条覆盖同一行为的用例：
- “Concurrent seven-feature requests share one scan, refresh removes vanished files and retires the old snapshot”
- “Closing after a refresh retires the superseded record without waiting for another launch”
- “A superseded partial snapshot is retired after its last reader releases it”

这次补的是“用真实索引文件再走一遍”的端到端证据，脚本在 `%TEMP%\tv-freshness.cjs`、`%TEMP%\tv-retire.cjs`（一次性，未入库）。

## 已知边界

- 若数据库被占用，`forgetMissing` 会抛错并**主动丢弃当前代际**（宁可重扫，也不留可复现旧文件的记录），这是刻意的取舍，见 `electron/unified-index.js` 的 `forgetMissingMany` 注释。
- 该逻辑只覆盖“通过 TV 的删除/清理”路径；用户在其他程序里的删除靠下次增量同步（change journal 或刷新）发现。
