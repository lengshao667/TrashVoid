# Codex 重复文件预算复核与真实 C: 测量

> 以下为修复前历史记录；最新结论见文末“修复后复验”。

本任务只新增 build/codex-dup-budget.cjs、build/codex-dup-budget-observe.cjs 与本报告。生产文件只读，不 commit/push/deliver，不调用真实文件删除或移动接口。

## 结论

1. 当前捕获的 indexed-duplicates.js 初始化 hashedBytes=0 后没有累加；不能保证总全文读取量限制为3GiB。单个候选若大于3GiB则会在0字节全文核对时直接结束，提示“最大的约3GB”与实际不符。
2. OFFSET按查询得到的行数推进，但本页删除哈希失败/硬链接行后，后续行的相对位置前移，会漏核对。仅更新grouping/payload/type不改变bytes/id排序，因此COMMIT本身不导致重复行；当前复现是漏行。
3. 正常预算break会离开for并执行COMMIT；异常会走close隐式回滚并清理该次分析，不能把异常当作成功的partial结果。只补累加仍有并发批次预算未求和的问题，隔离变体另行复现。
4. budgetReached/partial在正常find返回中存在；loadPage只返回groups/total/offset，不重复携带预算字段。主线plan只存partial，前端保留首屏analysis描述；这条路径依赖初次状态，不可宣称每个接口出口都有budgetReached。
5. 有限预算下“再扫描一次即可得到全部结果”没有续扫游标支持，同样顺序会重新核对同一前缀，应改成明确的部分结果或真正的继续核对。

## 测量口径

- 真实C:新建隔离索引，原盘只读，不使用或改写软件现有扫描数据库；临时索引/分析写入上述临时命名空间。OS页缓存不清空，index-cold不等于物理冷缓存。
- 从真实C:索引复用测大文件首屏与重复文件分析。保留现有忽略项，安装应用上下文为空，因此不以可删除标记为验收结果。云/网络路径保护仍使用生产模块。报告只输出汇总，不输出私人文件名、路径、哈希或内容。
- 生产目标源码在脚本启动时捕获并只在内存编译；末尾哈希记录主线是否在测量期间发生变化。逻辑复现使用模拟哈希回调与自建SQLite，不读取GiB级真实内容；这部分不是性能数据。
- 真实读取量通过透明FileHandle.read计数；采样/全文按AsyncLocalStorage区分。该计数包含随后校验失败的已读字节，因此可能高于生产verification成功读取计数。计时包含此仪器及汇总SQL的小额开销。
- 因已发现内置预算疑似失效，独立保护上限为全文4GiB、采样8GiB和重复阶段300秒；触发保护则报告未完成，不冒充正常耗时/预算返回。没有提权、没有清缓存、没有改系统设置。

## 真实 C: 数字与预算效果

- 装机归档：8b8be6a5b5b7fa9fca1e03dec5a618c92ef5322079232b6477b8df0090463628；被测重复模块与装机源码一致=true，目标源码SHA256=9cca12d9b96c034cacd9aef7b8e28d0aa58d8b2a6a744737b196bcc6d7db82c1。所列关键源码测量前后保持一致=true。
- Node v24.16.0；进程管理员=False，明确elevated=false；真实C:，样本不是合成盘。保护/排除项存在，partial=true，230处未读到；不将此结果表述为全部C:文件均已检查。

| 阶段 | 实际时间（秒） | 结果 |
|---|---:|---|
| 新建隔离C:索引 | 61.617 | 934147个文件；只扫描一次 |
| 复用后大文件首屏 | 2.898 / 2.875 / 2.843 | 中位数2.875；每次0次重新索引、首屏50项 |
| 复用后重复文件 | 145.22 | 未完成；全文超过外部4GiB保护后中止，不是正常扫描完成耗时 |

候选862,021个。采样调用17012次，成功16606、失败406，应用层read返回204054528字节（194.602MiB）；采样预筛再排除8026个，剩841,500个候选、逻辑大小41390020869字节（38.547GiB）。这些逻辑字节包含之后可能跳过的文件，不能当成必然读取量。

全文调用17次，完成16、失败1，应用层实际read返回4295324816字节（4.000333GiB），已比内置3GiB大1024.341MiB。当前函数没有正常返回，所以真实C:的budgetReached记录为null（不可编造false/true）、最终重复组数及正常完工耗时未知。外部停止原因=external-full-read-cap-4GiB。

**预算卡住了多少：内置3GiB没有挡住本次超过4GiB的全文读取。** 本次由独立保护截断，不能用预筛后逻辑总量减去4GiB冒充“内置预算节省量”。原始source计数器不累加的结论由静态源码及隔离4GiB复现共同确认；真实调用没有成功返回完整verification。read计数是应用读取的逻辑字节，不是SSD物理I/O，OS缓存未清空。

最后一个采样进度在141.164秒，说明到该时刻仍在采样；后续时间才包含预筛收尾、全文读取及保护退出。全文预算无法消除前面的候选整理和采样耗时。

## 正确性复现摘要

| 案例 | 观察到的结果 |
|---|---|
| 250行，第1行哈希失败并删除 | 后续第201行没被核对；成功248行，本应249行；没有重复访问 |
| 250行，第1行为硬链接并删除 | 同样漏第201行；partial仍为false |
| 4份1GiB候选（模拟读取） | 全文计数4GiB，hashedBytes=0，budgetReached=false |
| 2份4GiB候选（模拟读取） | 全文读取0，budgetReached=true；BEGIN后仍COMMIT，未漏提交；提示却说约3GB |
| 仅在内存补上累加的变体 | 2×1531MiB后剩10MiB，4路8MiB批次仍读32MiB，超过预算22MiB |
| 第64次核对的进度回调抛异常 | 当前页0个duplicate写入持久化，close隐式回滚，分析清理回调被调用 |

这些是隔离SQLite与模拟哈希结果，只用于循环/事务证明，绝不是GiB级真实磁盘性能样本。原始目标源码未改，累加修正仅存在于测试用内存编译变体。分页loadPage的字段为groups/total/offset；当前前端分页只换groups/total，保留首屏analysis说明，因此不应把缺少字段直接描述成“当前UI必然丢预算提示”。

## 数据支持的优化顺序

1. 先修预算累加、批次预留及OFFSET删除漏行。若要硬字节上限，在读取层计数/预留；读取完成后又校验失败的字节也要计入。
2. 大小预筛后的862021个候选中，硬链接168086个（19.50%）；其中>=256KiB的12089个本来已在采样前跳过。可将相同语义的可信links过滤前置到SQL，减少收集/临时表/逐条取行，但不能把19.5%候选减少直接当成19.5%采样时间收益。
3. 本次195MiB左右采样耗时很长，而4GiB全文读取发生在末段；先剖析采样中的路径、存储状态及身份前后校验，保留安全条件，减少重复元数据工作。当前采样4路可做4/8路对照，不能未经测量宣称加并发必然提速。
4. 当前12KiB头/中/尾采样，预筛剔除8026个；大于等于256KiB的非共享候选实际调用17012次。不能把准备阶段87.23GB到预筛后41.39GB的差值全部归功于采样，这还包含硬链接和失败项。缩短采样可能增加全文候选；先记录“淘汰逻辑字节/采样读字节”，再做采样长度A/B。
5. EXPLAIN证明既有(bytes,id)升序索引对混合排序使用临时B树；内存控制库增加(bytes DESC,id)后该额外排序消失。本次只证明执行计划差异，未声称实际C:延迟提升多少。
6. 若用户希望固定等待时间，应另外给收集/采样阶段设可解释的工作或时间预算，并提供部分结果/真正续扫；不要用“再扫描一次即可全部”掩盖同一前缀重跑。

## 复现

运行node build/codex-dup-budget.cjs，然后node build/codex-dup-budget-observe.cjs --write-report整理汇总。临时样本与隔离索引保留用于复核，没有删除或移动真实用户文件。脚本为本次捕获版本的缺陷复现，修复后旧缺陷断言应不再成立，不能把这种断言失败称为软件回归。

## 完整数字与复现证据

```json
{
  "startedAt": "2026-11-15T07:16:31.783Z",
  "node": "v24.16.0",
  "temporaryDirectory": "C:\\Users\\qsrgu\\AppData\\Local\\Temp\\codex-dup-budget-PSPS3K",
  "targetSourceSHA256": "9cca12d9b96c034cacd9aef7b8e28d0aa58d8b2a6a744737b196bcc6d7db82c1",
  "sourceBefore": {
    "indexed-duplicates.js": "9cca12d9b96c034cacd9aef7b8e28d0aa58d8b2a6a744737b196bcc6d7db82c1",
    "indexed-duplicates-worker.js": "c90475ba8de5f47bac529be98295e43610caa7b383f6e43ca98e9e8765f062ed",
    "scoped-runtime.js": "29f18db9e88dc6cb3afcf076fbc48926dd14d92857b9b8be137aae0ac5fe443a",
    "unified-runtime.js": "08b5504fb7f95aa16a4dd5601ba25b9489f43da8365c455acb211411999a795e",
    "unified-index.js": "73268f402da194c1743be3687c9ff27e819e2622c17954b55c5507cb67b682aa",
    "unified-index-store.js": "b53f2dc3aa4301472b6a96b4873c908564366aecf578bf4ac091dc3ef816f0e5",
    "file-operation-guard.js": "b69a354053abaeee1bef2e167182cfa484bf92ba2cb1cc87f4389372213f043b",
    "advanced-tools.js": "832e8c493c8d03f7fdf683435d88c3faaff0df366459be4c541a35087d253d74",
    "large-file-manager.js": "741c236cb572e5a4f6db06c1366bb40ef918ee2c35a19107a4522867eab5001d"
  },
  "logicalCases": [
    {
      "name": "offset-hash-failure",
      "simulationOnly": true,
      "accumulatorOnlyVariant": false,
      "inputRows": 250,
      "visits": 249,
      "distinctVisits": 249,
      "unvisitedIds": [
        200
      ],
      "sql": [
        "BEGIN",
        "COMMIT",
        "BEGIN",
        "COMMIT"
      ],
      "persistedDuplicateRows": 248,
      "cleanupCalled": false,
      "result": {
        "groups": 1,
        "partial": true,
        "budgetReached": false,
        "verification": {
          "candidates": 250,
          "sampledFiles": 0,
          "sampleReadBytes": 0,
          "prefilteredFiles": 0,
          "fullHashFiles": 248,
          "fullReadBytes": 2480,
          "hashedBytes": 0
        },
        "sourceNote": "使用统一完整清单，先快速排除不同内容，再按体积从大到小核对仍可能相同的文件。只展示全文核对一致的副本，所有结果均可翻页查看。移入回收站后仍占空间。"
      },
      "pageKeys": [
        "groups",
        "total",
        "offset"
      ]
    },
    {
      "name": "offset-hardlink",
      "simulationOnly": true,
      "accumulatorOnlyVariant": false,
      "inputRows": 250,
      "visits": 248,
      "distinctVisits": 248,
      "unvisitedIds": [
        200
      ],
      "sql": [
        "BEGIN",
        "COMMIT",
        "BEGIN",
        "COMMIT"
      ],
      "persistedDuplicateRows": 248,
      "cleanupCalled": false,
      "result": {
        "groups": 1,
        "partial": false,
        "budgetReached": false,
        "verification": {
          "candidates": 250,
          "sampledFiles": 0,
          "sampleReadBytes": 0,
          "prefilteredFiles": 0,
          "fullHashFiles": 248,
          "fullReadBytes": 2480,
          "hashedBytes": 0
        },
        "sourceNote": "使用统一完整清单，先快速排除不同内容，再按体积从大到小核对仍可能相同的文件。只展示全文核对一致的副本，所有结果均可翻页查看。移入回收站后仍占空间。"
      },
      "pageKeys": [
        "groups",
        "total",
        "offset"
      ]
    },
    {
      "name": "budget-not-accumulated",
      "simulationOnly": true,
      "accumulatorOnlyVariant": false,
      "inputRows": 4,
      "visits": 4,
      "distinctVisits": 4,
      "unvisitedIds": [],
      "sql": [
        "BEGIN",
        "COMMIT",
        "BEGIN",
        "COMMIT"
      ],
      "persistedDuplicateRows": 4,
      "cleanupCalled": false,
      "result": {
        "groups": 1,
        "partial": false,
        "budgetReached": false,
        "verification": {
          "candidates": 4,
          "sampledFiles": 4,
          "sampleReadBytes": 49152,
          "prefilteredFiles": 0,
          "fullHashFiles": 4,
          "fullReadBytes": 4294967296,
          "hashedBytes": 0
        },
        "sourceNote": "使用统一完整清单，先快速排除不同内容，再按体积从大到小核对仍可能相同的文件。只展示全文核对一致的副本，所有结果均可翻页查看。移入回收站后仍占空间。"
      },
      "pageKeys": [
        "groups",
        "total",
        "offset"
      ]
    },
    {
      "name": "oversized-first",
      "simulationOnly": true,
      "accumulatorOnlyVariant": false,
      "inputRows": 2,
      "visits": 0,
      "distinctVisits": 0,
      "unvisitedIds": [
        0,
        1
      ],
      "sql": [
        "BEGIN",
        "COMMIT",
        "BEGIN",
        "COMMIT"
      ],
      "persistedDuplicateRows": 0,
      "cleanupCalled": false,
      "result": {
        "groups": 0,
        "partial": true,
        "budgetReached": true,
        "verification": {
          "candidates": 2,
          "sampledFiles": 2,
          "sampleReadBytes": 24576,
          "prefilteredFiles": 0,
          "fullHashFiles": 0,
          "fullReadBytes": 0,
          "hashedBytes": 0,
          "budgetBytes": 3221225472
        },
        "sourceNote": "使用统一完整清单，先快速排除不同内容，再按体积从大到小核对仍可能相同的文件。只展示全文核对一致的副本，所有结果均可翻页查看。移入回收站后仍占空间。 本次只核对了最大的约 3 GB 候选，更小的重复文件这次没有核对；需要全部结果请再扫描一次。"
      },
      "pageKeys": [
        "groups",
        "total",
        "offset"
      ]
    },
    {
      "name": "parallel-overrun-after-accumulator-fix",
      "simulationOnly": true,
      "accumulatorOnlyVariant": true,
      "inputRows": 6,
      "visits": 6,
      "distinctVisits": 6,
      "unvisitedIds": [],
      "sql": [
        "BEGIN",
        "COMMIT",
        "BEGIN",
        "COMMIT"
      ],
      "persistedDuplicateRows": 6,
      "cleanupCalled": false,
      "result": {
        "groups": 2,
        "partial": true,
        "budgetReached": true,
        "verification": {
          "candidates": 6,
          "sampledFiles": 6,
          "sampleReadBytes": 73728,
          "prefilteredFiles": 0,
          "fullHashFiles": 6,
          "fullReadBytes": 3244294144,
          "hashedBytes": 3244294144,
          "budgetBytes": 3221225472
        },
        "sourceNote": "使用统一完整清单，先快速排除不同内容，再按体积从大到小核对仍可能相同的文件。只展示全文核对一致的副本，所有结果均可翻页查看。移入回收站后仍占空间。 本次只核对了最大的约 3 GB 候选，更小的重复文件这次没有核对；需要全部结果请再扫描一次。"
      },
      "pageKeys": [
        "groups",
        "total",
        "offset"
      ]
    },
    {
      "name": "exception-rollback",
      "simulationOnly": true,
      "accumulatorOnlyVariant": false,
      "inputRows": 70,
      "visits": 64,
      "distinctVisits": 64,
      "unvisitedIds": [
        64,
        65,
        66,
        67,
        68,
        69
      ],
      "sql": [
        "BEGIN"
      ],
      "persistedDuplicateRows": 0,
      "cleanupCalled": true,
      "failure": "synthetic progress failure"
    }
  ],
  "real": {
    "elevated": "False",
    "scope": {
      "root": "C:\\",
      "registeredAppsContext": "empty",
      "userIgnoreCount": 1759,
      "benchmarkNamespacesExcluded": 5,
      "cloudRoots": 1
    },
    "index": {
      "seconds": 61.617,
      "files": 934147,
      "partial": true,
      "unreadable": 230,
      "journal": true,
      "scans": 1
    },
    "large": [
      {
        "seconds": 2.898,
        "additionalScans": 0,
        "total": 934147,
        "firstPageItems": 50,
        "partial": true
      },
      {
        "seconds": 2.875,
        "additionalScans": 0,
        "total": 934147,
        "firstPageItems": 50,
        "partial": true
      },
      {
        "seconds": 2.843,
        "additionalScans": 0,
        "total": 934147,
        "firstPageItems": 50,
        "partial": true
      }
    ],
    "duplicates": {
      "completed": false,
      "seconds": 145.22,
      "budgetReached": null,
      "stopReason": "external-full-read-cap-4GiB",
      "error": {
        "name": "Error",
        "code": "ABORT_ERR",
        "message": "操作未正常完成；真实文件路径不写入报告。"
      },
      "metrics": {
        "sample": {
          "calls": 17012,
          "completed": 16606,
          "failed": 406,
          "readBytes": 204054528
        },
        "full": {
          "calls": 17,
          "completed": 16,
          "failed": 1,
          "readBytes": 4295324816
        },
        "progressCount": 265,
        "progressTail": [
          {
            "seconds": 136.83,
            "checked": 934147,
            "prechecked": 16256,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 137.234,
            "checked": 934147,
            "prechecked": 16320,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 137.605,
            "checked": 934147,
            "prechecked": 16384,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 138.172,
            "checked": 934147,
            "prechecked": 16448,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 138.871,
            "checked": 934147,
            "prechecked": 16512,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 139.273,
            "checked": 934147,
            "prechecked": 16576,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 139.692,
            "checked": 934147,
            "prechecked": 16640,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 140.111,
            "checked": 934147,
            "prechecked": 16704,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 140.436,
            "checked": 934147,
            "prechecked": 16768,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 140.888,
            "checked": 934147,
            "prechecked": 16832,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 141.065,
            "checked": 934147,
            "prechecked": 16896,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 141.164,
            "checked": 934147,
            "prechecked": 16960,
            "phase": "正在快速排除不同内容"
          }
        ],
        "collectedFiles": 934147,
        "candidates": 862021,
        "prepareRows": {
          "n": 862021,
          "bytes": 87229921303,
          "largest": 1073741824
        },
        "prefilteredFiles": 8026,
        "prefilterRows": {
          "n": 841500,
          "bytes": 41390020869,
          "largest": 373698352
        }
      }
    }
  },
  "safety": {
    "fullReadCapBytes": 4294967296,
    "sampleReadCapBytes": 8589934592,
    "duplicateWallSeconds": 300,
    "indexWallSeconds": 300
  },
  "finishedAt": "2026-11-15T07:20:11.565Z",
  "sourceAfter": {
    "indexed-duplicates.js": "9cca12d9b96c034cacd9aef7b8e28d0aa58d8b2a6a744737b196bcc6d7db82c1",
    "indexed-duplicates-worker.js": "c90475ba8de5f47bac529be98295e43610caa7b383f6e43ca98e9e8765f062ed",
    "scoped-runtime.js": "29f18db9e88dc6cb3afcf076fbc48926dd14d92857b9b8be137aae0ac5fe443a",
    "unified-runtime.js": "08b5504fb7f95aa16a4dd5601ba25b9489f43da8365c455acb211411999a795e",
    "unified-index.js": "73268f402da194c1743be3687c9ff27e819e2622c17954b55c5507cb67b682aa",
    "unified-index-store.js": "b53f2dc3aa4301472b6a96b4873c908564366aecf578bf4ac091dc3ef816f0e5",
    "file-operation-guard.js": "b69a354053abaeee1bef2e167182cfa484bf92ba2cb1cc87f4389372213f043b",
    "advanced-tools.js": "832e8c493c8d03f7fdf683435d88c3faaff0df366459be4c541a35087d253d74",
    "large-file-manager.js": "741c236cb572e5a4f6db06c1366bb40ef918ee2c35a19107a4522867eab5001d"
  },
  "sourceUnchanged": true,
  "postMeasurementObservation": {
    "observedAt": "2026-11-15T07:31:11.021Z",
    "candidatesFromFrozenIndex": {
      "n": 862021,
      "bytes": 87229921303,
      "largeCandidates": 29101,
      "hardlinkedCandidates": 168086,
      "largeHardlinkedCandidates": 12089,
      "largest": 1073741824
    },
    "linksColumn": "links",
    "duplicateSortPlan": [
      {
        "id": 8,
        "parent": 0,
        "notused": 224,
        "detail": "SCAN refs USING INDEX result_size"
      },
      {
        "id": 30,
        "parent": 0,
        "notused": 0,
        "detail": "USE TEMP B-TREE FOR LAST TERM OF ORDER BY"
      }
    ],
    "mixedOrderPlan": [
      {
        "id": 8,
        "parent": 0,
        "notused": 224,
        "detail": "SCAN refs USING INDEX codex_mixed_order"
      }
    ]
  },
  "installation": {
    "archiveSHA256": "8b8be6a5b5b7fa9fca1e03dec5a618c92ef5322079232b6477b8df0090463628",
    "duplicateSourceSHA256": "9cca12d9b96c034cacd9aef7b8e28d0aa58d8b2a6a744737b196bcc6d7db82c1",
    "targetMatchesInstalled": true
  }
}
```

## 还能从哪里省

- 先修正确性：累计真实readBytes，发起批次前按批次总量预留预算；改为bytes/id组合keyset或不在遍历集合上DELETE。异常与部分结果要明确区分。
- 候选预筛：记录prepare候选、采样成功/失败、prefilter淘汰数及剩余字节。硬链接目前可能先收集后逐条跳过，可在可信links元数据上前置过滤；不能跳过最终全文验证。
- SQL：ORDER BY bytes DESC,id与既有(bytes,id)升序索引的方向不完全一致，结合EXPLAIN结果评估混合方向索引；OFFSET还会反复跳过已处理前缀，keyset同时解决性能与删除漏行。
- 哈希并发：当前<=8MiB最多4路，大文件串行。先按本机采样/全文阶段占比做4/8路对照，不能凭直觉把大文件全并行；机械盘随机寻道可能变慢。
- 采样长度：>=256KiB候选取头/中/尾各4KiB（共12KiB）；若预筛本身占时很高，优先减少无效候选与重复元数据校验。缩短采样可能留下更多全文候选；扩大采样是否划算要用淘汰字节/额外采样字节的A/B衡量。
- 3GiB只约束全文阶段，不约束索引、收集、预筛、采样和分组；总耗时不会因此自动变成固定的几秒。

## 修复后复验

以上结论和数字为修复前历史记录。本节测试捕获的修复后源码，未修改electron/src/scripts、未装机、未删除真实文件。逻辑用例使用原版模块与模拟哈希，未再注入累加修正。真实C:仍使用新建隔离索引、原盘只读、非管理员、保留用户忽略项；排除所有此前同类基准临时目录，文件数可能与前次略有不同。

| 验收项 | 结果 | 观察 |
|---|---|---|
| (a) 累计全文预算 | 通过 | hashedBytes=3221225472; budgetReached=true |
| (b) offset-hash-failure | 失败 | 第201行已核对=false; 未核对id=200; 访问/去重=249/249 |
| (b) offset-hardlink | 失败 | 第201行已核对=false; 未核对id=200; 访问/去重=248/248 |
| (c) 批次预算求和 | 通过 | 全文=3070MiB; 上限=3072MiB; budgetReached=true |
| 预算break与异常事务 | 通过 | 超大文件全文=0; 异常页持久化=0 |

结论：(a) 通过；(b) 失败；(c) 通过。本节全部逻辑用例直接运行捕获的修复后生产源码；GiB级模拟只验证控制流。

分页仍存在的问题：candidates快照不删行，但当前查询在candidates JOIN refs之后才OFFSET；refs删除首行会让JOIN结果缩短，下一页仍跳过第201行。两个250行用例都复现，且没有重复核对。独立内存SQL对照：JOIN后OFFSET返回49行，第201行出现=false；先对candidates取固定分页窗口再JOIN返回50行，第201行出现=true。建议分页先在快照上完成，或使用candidates.rowid游标，避免对可缩短的JOIN结果使用OFFSET。没有更改生产实现。

事务：预算break的BEGIN/COMMIT配对；进度回调异常时当前页持久化0行，close隐式回滚。

真实C:索引934676个文件，耗时62.391秒；partial=true，未读项230。复用后大文件首屏2.815 / 2.799 / 2.825秒，中位数2.815秒。

重复文件185.023秒，正常返回=true，budgetReached=true，partial=true；候选862543，采样调用17111次、读取205185024字节（195.680MiB），预筛排除8026个。全文应用read返回3044554384字节（2.835462GiB）；成功结果计数hashedBytes=3044554384、fullReadBytes=3044554384。外部保护停止原因=未触发。应用层read包含随后失败的读取，不等同物理磁盘I/O。

源码SHA256=ccb40077e82a927c8a00fcf9572e48fdffb24f6b2aa9ce106941f7447ba47569；9个关键源码测量前后不变=true。装机归档SHA256=8b8be6a5b5b7fa9fca1e03dec5a618c92ef5322079232b6477b8df0090463628，装机重复模块与被测源码一致=false；因此只按本次对应源码解释结果，不把源码复验当装机验收。

剩余限制：成功result.readBytes累加没有覆盖读取后失败的字节；单个候选>3GiB仍会零全文读取结束；提示仍声称约3GB且再扫描可得到全部，未实现续扫；loadPage仍不携带budgetReached。下轮先修实际漏行，再做采样元数据和候选过滤优化。

复现命令：node build/codex-dup-budget.cjs，然后node build/codex-dup-budget-observe.cjs --write-report。主脚本在验收项失败时跑完测量并以非零状态退出，不能把真实C:正常返回误称为全部验收通过。

```json
{
  "startedAt": "2026-11-15T07:36:52.070Z",
  "node": "v24.16.0",
  "temporaryDirectory": "C:\\Users\\qsrgu\\AppData\\Local\\Temp\\codex-dup-budget-utDOmQ",
  "targetSourceSHA256": "ccb40077e82a927c8a00fcf9572e48fdffb24f6b2aa9ce106941f7447ba47569",
  "sourceBefore": {
    "indexed-duplicates.js": "ccb40077e82a927c8a00fcf9572e48fdffb24f6b2aa9ce106941f7447ba47569",
    "indexed-duplicates-worker.js": "c90475ba8de5f47bac529be98295e43610caa7b383f6e43ca98e9e8765f062ed",
    "scoped-runtime.js": "29f18db9e88dc6cb3afcf076fbc48926dd14d92857b9b8be137aae0ac5fe443a",
    "unified-runtime.js": "08b5504fb7f95aa16a4dd5601ba25b9489f43da8365c455acb211411999a795e",
    "unified-index.js": "73268f402da194c1743be3687c9ff27e819e2622c17954b55c5507cb67b682aa",
    "unified-index-store.js": "b53f2dc3aa4301472b6a96b4873c908564366aecf578bf4ac091dc3ef816f0e5",
    "file-operation-guard.js": "b69a354053abaeee1bef2e167182cfa484bf92ba2cb1cc87f4389372213f043b",
    "advanced-tools.js": "832e8c493c8d03f7fdf683435d88c3faaff0df366459be4c541a35087d253d74",
    "large-file-manager.js": "741c236cb572e5a4f6db06c1366bb40ef918ee2c35a19107a4522867eab5001d"
  },
  "logicalCases": [
    {
      "name": "offset-hash-failure",
      "simulationOnly": true,
      "inputRows": 250,
      "visits": 249,
      "distinctVisits": 249,
      "row201Visited": false,
      "unvisitedIds": [
        200
      ],
      "sql": [
        "BEGIN",
        "COMMIT",
        "BEGIN",
        "COMMIT"
      ],
      "persistedDuplicateRows": 248,
      "cleanupCalled": false,
      "result": {
        "groups": 1,
        "partial": true,
        "budgetReached": false,
        "verification": {
          "candidates": 250,
          "sampledFiles": 0,
          "sampleReadBytes": 0,
          "prefilteredFiles": 0,
          "fullHashFiles": 248,
          "fullReadBytes": 2480,
          "hashedBytes": 2480
        },
        "sourceNote": "使用统一完整清单，先快速排除不同内容，再按体积从大到小核对仍可能相同的文件。只展示全文核对一致的副本，所有结果均可翻页查看。移入回收站后仍占空间。"
      },
      "pageKeys": [
        "groups",
        "total",
        "offset"
      ]
    },
    {
      "name": "offset-hardlink",
      "simulationOnly": true,
      "inputRows": 250,
      "visits": 248,
      "distinctVisits": 248,
      "row201Visited": false,
      "unvisitedIds": [
        200
      ],
      "sql": [
        "BEGIN",
        "COMMIT",
        "BEGIN",
        "COMMIT"
      ],
      "persistedDuplicateRows": 248,
      "cleanupCalled": false,
      "result": {
        "groups": 1,
        "partial": false,
        "budgetReached": false,
        "verification": {
          "candidates": 250,
          "sampledFiles": 0,
          "sampleReadBytes": 0,
          "prefilteredFiles": 0,
          "fullHashFiles": 248,
          "fullReadBytes": 2480,
          "hashedBytes": 2480
        },
        "sourceNote": "使用统一完整清单，先快速排除不同内容，再按体积从大到小核对仍可能相同的文件。只展示全文核对一致的副本，所有结果均可翻页查看。移入回收站后仍占空间。"
      },
      "pageKeys": [
        "groups",
        "total",
        "offset"
      ]
    },
    {
      "name": "budget-accumulated",
      "simulationOnly": true,
      "inputRows": 4,
      "visits": 3,
      "distinctVisits": 3,
      "row201Visited": false,
      "unvisitedIds": [
        3
      ],
      "sql": [
        "BEGIN",
        "COMMIT",
        "BEGIN",
        "COMMIT"
      ],
      "persistedDuplicateRows": 3,
      "cleanupCalled": false,
      "result": {
        "groups": 1,
        "partial": true,
        "budgetReached": true,
        "verification": {
          "candidates": 4,
          "sampledFiles": 4,
          "sampleReadBytes": 49152,
          "prefilteredFiles": 0,
          "fullHashFiles": 3,
          "fullReadBytes": 3221225472,
          "hashedBytes": 3221225472,
          "budgetBytes": 3221225472
        },
        "sourceNote": "使用统一完整清单，先快速排除不同内容，再按体积从大到小核对仍可能相同的文件。只展示全文核对一致的副本，所有结果均可翻页查看。移入回收站后仍占空间。 本次只核对了最大的约 3 GB 候选，更小的重复文件这次没有核对；需要全部结果请再扫描一次。"
      },
      "pageKeys": [
        "groups",
        "total",
        "offset"
      ]
    },
    {
      "name": "oversized-first",
      "simulationOnly": true,
      "inputRows": 2,
      "visits": 0,
      "distinctVisits": 0,
      "row201Visited": false,
      "unvisitedIds": [
        0,
        1
      ],
      "sql": [
        "BEGIN",
        "COMMIT",
        "BEGIN",
        "COMMIT"
      ],
      "persistedDuplicateRows": 0,
      "cleanupCalled": false,
      "result": {
        "groups": 0,
        "partial": true,
        "budgetReached": true,
        "verification": {
          "candidates": 2,
          "sampledFiles": 2,
          "sampleReadBytes": 24576,
          "prefilteredFiles": 0,
          "fullHashFiles": 0,
          "fullReadBytes": 0,
          "hashedBytes": 0,
          "budgetBytes": 3221225472
        },
        "sourceNote": "使用统一完整清单，先快速排除不同内容，再按体积从大到小核对仍可能相同的文件。只展示全文核对一致的副本，所有结果均可翻页查看。移入回收站后仍占空间。 本次只核对了最大的约 3 GB 候选，更小的重复文件这次没有核对；需要全部结果请再扫描一次。"
      },
      "pageKeys": [
        "groups",
        "total",
        "offset"
      ]
    },
    {
      "name": "parallel-budget-sum",
      "simulationOnly": true,
      "inputRows": 6,
      "visits": 3,
      "distinctVisits": 3,
      "row201Visited": false,
      "unvisitedIds": [
        3,
        4,
        5
      ],
      "sql": [
        "BEGIN",
        "COMMIT",
        "BEGIN",
        "COMMIT"
      ],
      "persistedDuplicateRows": 2,
      "cleanupCalled": false,
      "result": {
        "groups": 1,
        "partial": true,
        "budgetReached": true,
        "verification": {
          "candidates": 6,
          "sampledFiles": 6,
          "sampleReadBytes": 73728,
          "prefilteredFiles": 0,
          "fullHashFiles": 3,
          "fullReadBytes": 3219128320,
          "hashedBytes": 3219128320,
          "budgetBytes": 3221225472
        },
        "sourceNote": "使用统一完整清单，先快速排除不同内容，再按体积从大到小核对仍可能相同的文件。只展示全文核对一致的副本，所有结果均可翻页查看。移入回收站后仍占空间。 本次只核对了最大的约 3 GB 候选，更小的重复文件这次没有核对；需要全部结果请再扫描一次。"
      },
      "pageKeys": [
        "groups",
        "total",
        "offset"
      ]
    },
    {
      "name": "exception-rollback",
      "simulationOnly": true,
      "inputRows": 70,
      "visits": 64,
      "distinctVisits": 64,
      "row201Visited": false,
      "unvisitedIds": [
        64,
        65,
        66,
        67,
        68,
        69
      ],
      "sql": [
        "BEGIN"
      ],
      "persistedDuplicateRows": 0,
      "cleanupCalled": true,
      "failure": "synthetic progress failure"
    }
  ],
  "real": {
    "elevated": "False",
    "scope": {
      "root": "C:\\",
      "registeredAppsContext": "empty",
      "userIgnoreCount": 1759,
      "benchmarkNamespacesExcluded": 7,
      "cloudRoots": 1
    },
    "index": {
      "seconds": 62.391,
      "files": 934676,
      "partial": true,
      "unreadable": 230,
      "journal": true,
      "scans": 1
    },
    "large": [
      {
        "seconds": 2.815,
        "additionalScans": 0,
        "total": 934676,
        "firstPageItems": 50,
        "partial": true
      },
      {
        "seconds": 2.799,
        "additionalScans": 0,
        "total": 934676,
        "firstPageItems": 50,
        "partial": true
      },
      {
        "seconds": 2.825,
        "additionalScans": 0,
        "total": 934676,
        "firstPageItems": 50,
        "partial": true
      }
    ],
    "duplicates": {
      "completed": true,
      "seconds": 185.023,
      "budgetReached": true,
      "partial": true,
      "scannedFiles": 934676,
      "groups": 2,
      "hashFailures": 413,
      "sharedFilesSkipped": 12089,
      "verification": {
        "candidates": 862543,
        "sampledFiles": 16698,
        "sampleReadBytes": 205185024,
        "prefilteredFiles": 8026,
        "fullHashFiles": 11,
        "fullReadBytes": 3044554384,
        "hashedBytes": 3044554384,
        "budgetBytes": 3221225472
      },
      "metrics": {
        "sample": {
          "calls": 17111,
          "completed": 16698,
          "failed": 413,
          "readBytes": 205185024
        },
        "full": {
          "calls": 11,
          "completed": 11,
          "failed": 0,
          "readBytes": 3044554384
        },
        "progressCount": 267,
        "progressTail": [
          {
            "seconds": 152.057,
            "checked": 934676,
            "prechecked": 16384,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 152.508,
            "checked": 934676,
            "prechecked": 16448,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 152.996,
            "checked": 934676,
            "prechecked": 16512,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 153.589,
            "checked": 934676,
            "prechecked": 16576,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 154.177,
            "checked": 934676,
            "prechecked": 16640,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 154.473,
            "checked": 934676,
            "prechecked": 16704,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 154.777,
            "checked": 934676,
            "prechecked": 16768,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 155.13,
            "checked": 934676,
            "prechecked": 16832,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 155.45,
            "checked": 934676,
            "prechecked": 16896,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 155.802,
            "checked": 934676,
            "prechecked": 16960,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 156.213,
            "checked": 934676,
            "prechecked": 17024,
            "phase": "正在快速排除不同内容"
          },
          {
            "seconds": 156.681,
            "checked": 934676,
            "prechecked": 17088,
            "phase": "正在快速排除不同内容"
          }
        ],
        "collectedFiles": 934676,
        "candidates": 862543,
        "prepareRows": {
          "n": 862543,
          "bytes": 87911663800,
          "largest": 1073741824
        },
        "prefilteredFiles": 8026,
        "prefilterRows": {
          "n": 842015,
          "bytes": 41570426911,
          "largest": 373698352
        }
      },
      "sourceNote": "使用统一完整清单，先快速排除不同内容，再按体积从大到小核对仍可能相同的文件。只展示全文核对一致的副本，所有结果均可翻页查看。移入回收站后仍占空间。 本次只核对了最大的约 3 GB 候选，更小的重复文件这次没有核对；需要全部结果请再扫描一次。",
      "pageKeys": [
        "groups",
        "total",
        "offset"
      ]
    }
  },
  "safety": {
    "fullReadCapBytes": 4294967296,
    "sampleReadCapBytes": 8589934592,
    "duplicateWallSeconds": 300,
    "indexWallSeconds": 300
  },
  "checks": [
    {
      "name": "(a) 累计全文预算",
      "observed": "hashedBytes=3221225472; budgetReached=true",
      "passed": true
    },
    {
      "name": "(b) offset-hash-failure",
      "observed": "第201行已核对=false; 未核对id=200; 访问/去重=249/249",
      "passed": false,
      "assertion": "Expected values to be strictly equal:\n\nfalse !== true\n"
    },
    {
      "name": "(b) offset-hardlink",
      "observed": "第201行已核对=false; 未核对id=200; 访问/去重=248/248",
      "passed": false,
      "assertion": "Expected values to be strictly equal:\n\nfalse !== true\n"
    },
    {
      "name": "(c) 批次预算求和",
      "observed": "全文=3070MiB; 上限=3072MiB; budgetReached=true",
      "passed": true
    },
    {
      "name": "预算break与异常事务",
      "observed": "超大文件全文=0; 异常页持久化=0",
      "passed": true
    }
  ],
  "finishedAt": "2026-11-15T07:41:12.507Z",
  "sourceAfter": {
    "indexed-duplicates.js": "ccb40077e82a927c8a00fcf9572e48fdffb24f6b2aa9ce106941f7447ba47569",
    "indexed-duplicates-worker.js": "c90475ba8de5f47bac529be98295e43610caa7b383f6e43ca98e9e8765f062ed",
    "scoped-runtime.js": "29f18db9e88dc6cb3afcf076fbc48926dd14d92857b9b8be137aae0ac5fe443a",
    "unified-runtime.js": "08b5504fb7f95aa16a4dd5601ba25b9489f43da8365c455acb211411999a795e",
    "unified-index.js": "73268f402da194c1743be3687c9ff27e819e2622c17954b55c5507cb67b682aa",
    "unified-index-store.js": "b53f2dc3aa4301472b6a96b4873c908564366aecf578bf4ac091dc3ef816f0e5",
    "file-operation-guard.js": "b69a354053abaeee1bef2e167182cfa484bf92ba2cb1cc87f4389372213f043b",
    "advanced-tools.js": "832e8c493c8d03f7fdf683435d88c3faaff0df366459be4c541a35087d253d74",
    "large-file-manager.js": "741c236cb572e5a4f6db06c1366bb40ef918ee2c35a19107a4522867eab5001d"
  },
  "sourceUnchanged": true,
  "postMeasurementObservation": {
    "observedAt": "2026-11-15T07:41:34.011Z",
    "candidatesFromFrozenIndex": {
      "n": 862543,
      "bytes": 87911663800,
      "largeCandidates": 29200,
      "hardlinkedCandidates": 168086,
      "largeHardlinkedCandidates": 12089,
      "largest": 1073741824
    },
    "linksColumn": "links",
    "duplicateSortPlan": [
      {
        "id": 8,
        "parent": 0,
        "notused": 224,
        "detail": "SCAN refs USING INDEX result_size"
      },
      {
        "id": 30,
        "parent": 0,
        "notused": 0,
        "detail": "USE TEMP B-TREE FOR LAST TERM OF ORDER BY"
      }
    ],
    "mixedOrderPlan": [
      {
        "id": 8,
        "parent": 0,
        "notused": 224,
        "detail": "SCAN refs USING INDEX codex_mixed_order"
      }
    ],
    "pagingControl": {
      "joinedOffsetRows": 49,
      "joinedOffsetVisits201": false,
      "snapshotWindowRows": 50,
      "snapshotWindowVisits201": true
    }
  },
  "installation": {
    "archiveSHA256": "8b8be6a5b5b7fa9fca1e03dec5a618c92ef5322079232b6477b8df0090463628",
    "duplicateSourceSHA256": "9cca12d9b96c034cacd9aef7b8e28d0aa58d8b2a6a744737b196bcc6d7db82c1",
    "targetMatchesInstalled": false
  },
  "summary": "结论：(a) 通过；(b) 失败；(c) 通过。本节全部逻辑用例直接运行捕获的修复后生产源码；GiB级模拟只验证控制流。\n\n分页仍存在的问题：candidates快照不删行，但当前查询在candidates JOIN refs之后才OFFSET；refs删除首行会让JOIN结果缩短，下一页仍跳过第201行。两个250行用例都复现，且没有重复核对。独立内存SQL对照：JOIN后OFFSET返回49行，第201行出现=false；先对candidates取固定分页窗口再JOIN返回50行，第201行出现=true。建议分页先在快照上完成，或使用candidates.rowid游标，避免对可缩短的JOIN结果使用OFFSET。没有更改生产实现。\n\n事务：预算break的BEGIN/COMMIT配对；进度回调异常时当前页持久化0行，close隐式回滚。\n\n真实C:索引934676个文件，耗时62.391秒；partial=true，未读项230。复用后大文件首屏2.815 / 2.799 / 2.825秒，中位数2.815秒。\n\n重复文件185.023秒，正常返回=true，budgetReached=true，partial=true；候选862543，采样调用17111次、读取205185024字节（195.680MiB），预筛排除8026个。全文应用read返回3044554384字节（2.835462GiB）；成功结果计数hashedBytes=3044554384、fullReadBytes=3044554384。外部保护停止原因=未触发。应用层read包含随后失败的读取，不等同物理磁盘I/O。\n\n源码SHA256=ccb40077e82a927c8a00fcf9572e48fdffb24f6b2aa9ce106941f7447ba47569；9个关键源码测量前后不变=true。装机归档SHA256=8b8be6a5b5b7fa9fca1e03dec5a618c92ef5322079232b6477b8df0090463628，装机重复模块与被测源码一致=false；因此只按本次对应源码解释结果，不把源码复验当装机验收。\n\n剩余限制：成功result.readBytes累加没有覆盖读取后失败的字节；单个候选>3GiB仍会零全文读取结束；提示仍声称约3GB且再扫描可得到全部，未实现续扫；loadPage仍不携带budgetReached。下轮先修实际漏行，再做采样元数据和候选过滤优化。\n\n复现命令：node build/codex-dup-budget.cjs，然后node build/codex-dup-budget-observe.cjs --write-report。主脚本在验收项失败时跑完测量并以非零状态退出，不能把真实C:正常返回误称为全部验收通过。"
}
```
