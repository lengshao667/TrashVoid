# Codex 扫描性能测量

测量时间：2026-11-15T06:42:51.483Z 至 2026-11-15T06:43:11.845Z（UTC；北京时间加8小时）。

## 环境与边界

- Node v24.16.0，win32，被测盘 C:\；当前进程管理员：False，扫描明确设置 elevated=false，不请求提权。
- 使用独立临时目录内 10160 个合成文件，约 207.98 MiB；32组真重复，每组2份，另96份同大小不同内容文件。未读取真实扫描数据库或真实用户文件内容，也未输出私人文件名。C卷真实USN日志只由生产代码用于范围过滤；未操作真实文件清理。
- 临时目录：`C:\Users\qsrgu\AppData\Local\Temp\codex-scan-bench-YOXONL`，样本保留。索引/分析只写此命名空间；运行时可以清理它自己生成的派生SQLite文件。
- cold仅表示该命名空间没有索引，不代表物理磁盘冷缓存；没有重启或清空系统页缓存，文件刚写入，OS缓存偏warm。warm为同一进程、同一范围、已有索引。
- 大文件调用生产createLargeFileManager.find→findLargeFiles；重复文件调用findIndexedDuplicates。安装软件/忽略项上下文为空，用于隔离扫描与分析耗时；不包含真实安装清单读取、IPC、UI绘制和启动程序耗时。
- 以下数值仅适用于此合成数据，不能当成C盘90–100万真实文件的秒数承诺，也不能按文件数简单外推。

## 测量数字

首次索引：**1.94321 秒**，文件数 10160，USN日志可用=true，partial=false。

| 功能 | reuse | 索引阶段中位数（秒） | 内容/查询阶段中位数（秒） | 总耗时中位数（秒） | 样本数 | 新建全量索引次数 |
|---|---|---:|---:|---:|---:|---|
| large | false | 0.118226 | 0.052303 | 0.179197 | 3 | 0, 1, 0 |
| large | true | 0.000607 | 0.045837 | 0.054162 | 3 | 0, 0, 0 |
| duplicates | false | 0.080703 | 1.325864 | 1.752942 | 3 | 0, 0, 1 |
| duplicates | true | 0.00097 | 1.242599 | 1.243556 | 3 | 0, 0, 0 |

总耗时=索引就绪+结果首屏/重复内容核对；不计结果释放与运行时关闭。中位数各自计算，因此阶段中位数之和未必等于总中位数。每种模式3次，顺序false/true/true/false/false/true。

### 无USN控制组

使用生产createUnifiedIndex的默认changeJournal=null，确实测量全量枚举回退；不是伪装成真实Windows USN路径。

| 状态 | 秒 | 新建全量索引次数 | 文件数 |
|---|---:|---:|---:|
| index-cold | 0.600592 | 1 | 10161 |
| warm-reuse | 0.000351 | 0 | 10161 |
| warm-no-reuse | 0.672011 | 1 | 10161 |
| warm-reuse-again | 0.000292 | 0 | 10161 |

## 解释测量的补充约束

- 每个功能不复用的3个样本中均只有1次全量重建，其余走USN同步；reuse样本均未重新枚举。部分warm代次存在journalUnresolved，记录为partial；后续非复用调用可能触发重建来消除未决状态。它们的新鲜度与完整度不同，不能只比较速度并认为语义完全等价。逐次indexState已保留供核查。
- 无USN控制组的index-cold只是新的索引命名空间；辅助进程、程序集和OS页缓存此时已warm，不能与首测1.94321秒直接相减来估算USN本身开销。
- 重复文件基线每次采样160份，读取1,966,080字节；排除96份，全文核对64份、读取67,108,864字节，得到32组。每轮都有结果数和读取量自检。
- onProgress.checked是10160个原始索引文件，不是160个候选的总数；prechecked与hashes属于不同阶段，不能拿hashes/checked当精确百分比。小于64份候选时，阶段内可能没有回调。

## 源码定位与复现

- scoped-runtime.js:92–179：reuse、补扫/未决状态与ensure/ready选择；内部索引syncInterval=0。
- unified-runtime.js:18–29：waitForIndex和indexedFiles；unified-index.js:182–298：ensure、USN路径与ready。
- scoped-runtime.js:265–285：scheduleMissing清空snapshot/repaired及失败后的invalidate。
- large-file-manager.js:19–56：结果与10分钟token、删除前上下文和身份重验。
- indexed-duplicates.js:140–225：采样/全文校验与进度；226起：逐组删除前实时哈希；openReportCopies的来源数据库身份/data_version检查属于报告读取路径。
- 复现数字：`node build/codex-bench-scans.cjs`；显式覆盖本报告：`node build/codex-bench-scans.cjs --write-report --replace-report`。只生成/改变隔离临时样本，默认不覆盖报告。
- `build/codex-bench-scans.cjs` 受既有 `.gitignore` 的 `build/*` 忽略；脚本实际存在，本任务没有修改 `.gitignore` 或暂存文件。

## 三个问题

1. **主因是否每次未复用、整盘重扫？** 不能把“未传reuse”直接等同于“每次全盘重扫”。scoped-runtime无reuse会ensure(refresh:true)，有可用USN时可同步增量或无变化直接返回；无日志/日志缺口/重建等情况下才重新枚举。请以表内scans和无USN控制组区分。重复文件复用以后仍有采样、全文哈希、SQLite分组和worker开销，实际主因受文件内容与候选数量影响。当前主线入口见文末，已包含reuse:true；交接文档中的入口定位是较早状态。

2. **reuse:true时warm各多久？** 在上述合成样本上，大文件总耗时中位数 **0.054162秒**，重复文件 **1.243556秒**；索引与第二阶段详见表。真实C盘耗时尚未在本任务测量，不把合成值作为装机对比。

3. **正确性风险与失效判断？** 存在。实验直接新增一个合成文件、把已索引样本由32字节改为2MiB、改写一份重复样本内容；reuse结果与刷新结果见下面原始数据。reuse只走ready/ensure默认路径，根身份相同可直接返回内存代次，不会因子文件变化自动扫描USN；scoped-runtime内部syncInterval=0，也没有按分钟自动让snapshot过期。外部文件新增/变大可能漏报或大小陈旧；重复候选会重新验证身份/尺寸/时间并重读内容，过期样本通常跳过并标partial，而非授权删除。

- unified-runtime.waitForIndex默认调用ready（没有ready才ensure），只有options.refresh才主动ensure刷新；waitForTask负责取消等待，不是新鲜度检查。
- unified-index.ensure先检查disposed、已手动清除、clearing、jobs、generation/cancellation及根目录身份；未要求refresh且内存代次身份相同就返回。refresh路径检查USN游标、目录变化和metadata；日志缺口可退回基线，读不到日志也可能报错，不能默认为安全增量。
- scoped-runtime的权限补扫代次、rootIdentity、scope、owner/label会另行校验；权限未决时ready会等待决策。scheduleMissing清空record.snapshot/repaired并串行更新删除记录，失败会invalidate；显式invalidate/clear之后不能继续沿用原内存指针。
- 大文件列表主要来自索引、不是逐行live-stat；删除前manager.trash会重取归属与忽略上下文并validateDeletion校验fileIdentity。结果10分钟token过期是操作计划寿命，不等于扫描内容刷新。重复删除会对组内成员重新哈希，移动前再验证保留项和待删项的validateFileSnapshot；来源数据库身份/data_version另用于openReportCopies的报告读取检查。上述保护减少误删，不保证陈旧清单完整。
- 因此建议将“快速展示已有结果”和“异步同步/刷新新鲜度”区分；保留现有删除前验证。不能只加reuse:true就声称记录始终最新。

## 进度与完整原始数字

每次findIndexedDuplicates的onProgress序列（含阶段、时刻、checked/prechecked/hashes）完整保留在runs.progress。无回调不能解释成扫描挂死；当前实现以64个文件为回调间隔，小候选集可能没有可见事件。

```json
{
  "startedAt": "2026-11-15T06:42:51.483Z",
  "finishedAt": "2026-11-15T06:43:11.845Z",
  "platform": "win32",
  "node": "v24.16.0",
  "elevated": "False",
  "elevationRequested": false,
  "dataset": {
    "drive": "C:\\",
    "root": "C:\\Users\\qsrgu\\AppData\\Local\\Temp\\codex-scan-bench-YOXONL\\data",
    "files": 10160,
    "smallFiles": 10000,
    "duplicatePairs": 32,
    "sameSizeDistinctFiles": 96,
    "bytes": 218087160,
    "realUserFilesRead": false
  },
  "scope": "Production Windows scoped-runtime + workerScan; generated samples; registry/exclusion context empty; no UI/IPC latency.",
  "coldDefinition": "No existing index in this generated namespace. OS page cache is not flushed; samples were just generated.",
  "cold": {
    "seconds": 1.94321,
    "scans": 1,
    "journalQueries": 1,
    "journalReads": 1,
    "files": 10160,
    "partial": false,
    "journalAvailable": true,
    "syncUnavailable": false,
    "nativeMode": "baseline"
  },
  "summary": {
    "large": {
      "false": {
        "samples": 3,
        "indexSeconds": 0.118226,
        "analysisSeconds": 0.052303,
        "totalSeconds": 0.179197,
        "scans": [
          0,
          1,
          0
        ]
      },
      "true": {
        "samples": 3,
        "indexSeconds": 0.000607,
        "analysisSeconds": 0.045837,
        "totalSeconds": 0.054162,
        "scans": [
          0,
          0,
          0
        ]
      }
    },
    "duplicates": {
      "false": {
        "samples": 3,
        "indexSeconds": 0.080703,
        "analysisSeconds": 1.325864,
        "totalSeconds": 1.752942,
        "scans": [
          0,
          0,
          1
        ]
      },
      "true": {
        "samples": 3,
        "indexSeconds": 0.00097,
        "analysisSeconds": 1.242599,
        "totalSeconds": 1.243556,
        "scans": [
          0,
          0,
          0
        ]
      }
    }
  },
  "runs": [
    {
      "label": "warm-1",
      "feature": "large",
      "reuse": false,
      "indexSeconds": 0.118226,
      "analysisSeconds": 0.060971,
      "totalSeconds": 0.179197,
      "wallIncludingDisposalSeconds": 0.184142,
      "disposalSeconds": 0.001575,
      "scans": 0,
      "journalQueries": 1,
      "journalReads": 1,
      "indexState": {
        "partial": true,
        "unreadable": 0,
        "journalUnresolved": 1,
        "syncMode": "incremental",
        "journalAvailable": true
      },
      "result": {
        "files": 10160,
        "total": 10160,
        "firstPageItems": 50,
        "partial": true
      },
      "progress": []
    },
    {
      "label": "warm-2",
      "feature": "large",
      "reuse": true,
      "indexSeconds": 0.011869,
      "analysisSeconds": 0.044675,
      "totalSeconds": 0.056544,
      "wallIncludingDisposalSeconds": 0.060629,
      "disposalSeconds": 0.001291,
      "scans": 0,
      "journalQueries": 0,
      "journalReads": 0,
      "indexState": {
        "partial": true,
        "unreadable": 0,
        "journalUnresolved": 1,
        "syncMode": "incremental",
        "journalAvailable": true
      },
      "result": {
        "files": 10160,
        "total": 10160,
        "firstPageItems": 50,
        "partial": true
      },
      "progress": []
    },
    {
      "label": "warm-3",
      "feature": "large",
      "reuse": true,
      "indexSeconds": 0.0006,
      "analysisSeconds": 0.045837,
      "totalSeconds": 0.046437,
      "wallIncludingDisposalSeconds": 0.050992,
      "disposalSeconds": 0.00134,
      "scans": 0,
      "journalQueries": 0,
      "journalReads": 0,
      "indexState": {
        "partial": true,
        "unreadable": 0,
        "journalUnresolved": 1,
        "syncMode": "incremental",
        "journalAvailable": true
      },
      "result": {
        "files": 10160,
        "total": 10160,
        "firstPageItems": 50,
        "partial": true
      },
      "progress": []
    },
    {
      "label": "warm-4",
      "feature": "large",
      "reuse": false,
      "indexSeconds": 0.659359,
      "analysisSeconds": 0.051456,
      "totalSeconds": 0.710815,
      "wallIncludingDisposalSeconds": 0.714911,
      "disposalSeconds": 0.001278,
      "scans": 1,
      "journalQueries": 1,
      "journalReads": 1,
      "indexState": {
        "partial": false,
        "unreadable": 0,
        "journalUnresolved": 0,
        "syncMode": "baseline",
        "permissionDecision": "deferred",
        "journalAvailable": true
      },
      "result": {
        "files": 10160,
        "total": 10160,
        "firstPageItems": 50,
        "partial": false
      },
      "progress": []
    },
    {
      "label": "warm-5",
      "feature": "large",
      "reuse": false,
      "indexSeconds": 0.057414,
      "analysisSeconds": 0.052303,
      "totalSeconds": 0.109717,
      "wallIncludingDisposalSeconds": 0.114787,
      "disposalSeconds": 0.001388,
      "scans": 0,
      "journalQueries": 1,
      "journalReads": 1,
      "indexState": {
        "partial": false,
        "unreadable": 0,
        "journalUnresolved": 0,
        "syncMode": "baseline",
        "permissionDecision": "deferred",
        "journalAvailable": true
      },
      "result": {
        "files": 10160,
        "total": 10160,
        "firstPageItems": 50,
        "partial": false
      },
      "progress": []
    },
    {
      "label": "warm-6",
      "feature": "large",
      "reuse": true,
      "indexSeconds": 0.000607,
      "analysisSeconds": 0.053555,
      "totalSeconds": 0.054162,
      "wallIncludingDisposalSeconds": 0.058695,
      "disposalSeconds": 0.001382,
      "scans": 0,
      "journalQueries": 0,
      "journalReads": 0,
      "indexState": {
        "partial": false,
        "unreadable": 0,
        "journalUnresolved": 0,
        "syncMode": "baseline",
        "permissionDecision": "deferred",
        "journalAvailable": true
      },
      "result": {
        "files": 10160,
        "total": 10160,
        "firstPageItems": 50,
        "partial": false
      },
      "progress": []
    },
    {
      "label": "warm-1",
      "feature": "duplicates",
      "reuse": false,
      "indexSeconds": 0.040163,
      "analysisSeconds": 1.712779,
      "totalSeconds": 1.752942,
      "wallIncludingDisposalSeconds": 1.758649,
      "disposalSeconds": 0.002509,
      "scans": 0,
      "journalQueries": 1,
      "journalReads": 1,
      "indexState": {
        "partial": false,
        "unreadable": 0,
        "journalUnresolved": 0,
        "syncMode": "baseline",
        "permissionDecision": "deferred",
        "journalAvailable": true
      },
      "result": {
        "files": 10160,
        "groups": 32,
        "verification": {
          "candidates": 160,
          "sampledFiles": 160,
          "sampleReadBytes": 1966080,
          "prefilteredFiles": 96,
          "fullHashFiles": 64,
          "fullReadBytes": 67108864
        },
        "hashFailures": 0,
        "partial": false
      },
      "progress": [
        {
          "seconds": 0.770762,
          "checked": 10160,
          "prechecked": 64,
          "phase": "正在快速排除不同内容"
        },
        {
          "seconds": 1.086293,
          "checked": 10160,
          "prechecked": 128,
          "phase": "正在快速排除不同内容"
        },
        {
          "seconds": 1.577087,
          "checked": 10160,
          "hashes": 64,
          "phase": "正在核对候选内容"
        }
      ]
    },
    {
      "label": "warm-2",
      "feature": "duplicates",
      "reuse": true,
      "indexSeconds": 0.00097,
      "analysisSeconds": 1.234494,
      "totalSeconds": 1.235464,
      "wallIncludingDisposalSeconds": 1.242392,
      "disposalSeconds": 0.002732,
      "scans": 0,
      "journalQueries": 0,
      "journalReads": 0,
      "indexState": {
        "partial": false,
        "unreadable": 0,
        "journalUnresolved": 0,
        "syncMode": "baseline",
        "permissionDecision": "deferred",
        "journalAvailable": true
      },
      "result": {
        "files": 10160,
        "groups": 32,
        "verification": {
          "candidates": 160,
          "sampledFiles": 160,
          "sampleReadBytes": 1966080,
          "prefilteredFiles": 96,
          "fullHashFiles": 64,
          "fullReadBytes": 67108864
        },
        "hashFailures": 0,
        "partial": false
      },
      "progress": [
        {
          "seconds": 0.363235,
          "checked": 10160,
          "prechecked": 64,
          "phase": "正在快速排除不同内容"
        },
        {
          "seconds": 0.618805,
          "checked": 10160,
          "prechecked": 128,
          "phase": "正在快速排除不同内容"
        },
        {
          "seconds": 1.088532,
          "checked": 10160,
          "hashes": 64,
          "phase": "正在核对候选内容"
        }
      ]
    },
    {
      "label": "warm-3",
      "feature": "duplicates",
      "reuse": true,
      "indexSeconds": 0.000957,
      "analysisSeconds": 1.242599,
      "totalSeconds": 1.243556,
      "wallIncludingDisposalSeconds": 1.24983,
      "disposalSeconds": 0.002782,
      "scans": 0,
      "journalQueries": 0,
      "journalReads": 0,
      "indexState": {
        "partial": false,
        "unreadable": 0,
        "journalUnresolved": 0,
        "syncMode": "baseline",
        "permissionDecision": "deferred",
        "journalAvailable": true
      },
      "result": {
        "files": 10160,
        "groups": 32,
        "verification": {
          "candidates": 160,
          "sampledFiles": 160,
          "sampleReadBytes": 1966080,
          "prefilteredFiles": 96,
          "fullHashFiles": 64,
          "fullReadBytes": 67108864
        },
        "hashFailures": 0,
        "partial": false
      },
      "progress": [
        {
          "seconds": 0.388655,
          "checked": 10160,
          "prechecked": 64,
          "phase": "正在快速排除不同内容"
        },
        {
          "seconds": 0.641525,
          "checked": 10160,
          "prechecked": 128,
          "phase": "正在快速排除不同内容"
        },
        {
          "seconds": 1.097514,
          "checked": 10160,
          "hashes": 64,
          "phase": "正在核对候选内容"
        }
      ]
    },
    {
      "label": "warm-4",
      "feature": "duplicates",
      "reuse": false,
      "indexSeconds": 0.080703,
      "analysisSeconds": 1.197618,
      "totalSeconds": 1.278321,
      "wallIncludingDisposalSeconds": 1.284358,
      "disposalSeconds": 0.002239,
      "scans": 0,
      "journalQueries": 1,
      "journalReads": 1,
      "indexState": {
        "partial": true,
        "unreadable": 0,
        "journalUnresolved": 3,
        "syncMode": "incremental",
        "journalAvailable": true
      },
      "result": {
        "files": 10160,
        "groups": 32,
        "verification": {
          "candidates": 160,
          "sampledFiles": 160,
          "sampleReadBytes": 1966080,
          "prefilteredFiles": 96,
          "fullHashFiles": 64,
          "fullReadBytes": 67108864
        },
        "hashFailures": 0,
        "partial": true
      },
      "progress": [
        {
          "seconds": 0.382105,
          "checked": 10160,
          "prechecked": 64,
          "phase": "正在快速排除不同内容"
        },
        {
          "seconds": 0.622421,
          "checked": 10160,
          "prechecked": 128,
          "phase": "正在快速排除不同内容"
        },
        {
          "seconds": 1.059195,
          "checked": 10160,
          "hashes": 64,
          "phase": "正在核对候选内容"
        }
      ]
    },
    {
      "label": "warm-5",
      "feature": "duplicates",
      "reuse": false,
      "indexSeconds": 0.644585,
      "analysisSeconds": 1.325864,
      "totalSeconds": 1.970449,
      "wallIncludingDisposalSeconds": 1.976991,
      "disposalSeconds": 0.002896,
      "scans": 1,
      "journalQueries": 1,
      "journalReads": 1,
      "indexState": {
        "partial": false,
        "unreadable": 0,
        "journalUnresolved": 0,
        "syncMode": "baseline",
        "permissionDecision": "deferred",
        "journalAvailable": true
      },
      "result": {
        "files": 10160,
        "groups": 32,
        "verification": {
          "candidates": 160,
          "sampledFiles": 160,
          "sampleReadBytes": 1966080,
          "prefilteredFiles": 96,
          "fullHashFiles": 64,
          "fullReadBytes": 67108864
        },
        "hashFailures": 0,
        "partial": false
      },
      "progress": [
        {
          "seconds": 0.412951,
          "checked": 10160,
          "prechecked": 64,
          "phase": "正在快速排除不同内容"
        },
        {
          "seconds": 0.681061,
          "checked": 10160,
          "prechecked": 128,
          "phase": "正在快速排除不同内容"
        },
        {
          "seconds": 1.168353,
          "checked": 10160,
          "hashes": 64,
          "phase": "正在核对候选内容"
        }
      ]
    },
    {
      "label": "warm-6",
      "feature": "duplicates",
      "reuse": true,
      "indexSeconds": 0.001295,
      "analysisSeconds": 1.263062,
      "totalSeconds": 1.264357,
      "wallIncludingDisposalSeconds": 1.270356,
      "disposalSeconds": 0.002844,
      "scans": 0,
      "journalQueries": 0,
      "journalReads": 0,
      "indexState": {
        "partial": false,
        "unreadable": 0,
        "journalUnresolved": 0,
        "syncMode": "baseline",
        "permissionDecision": "deferred",
        "journalAvailable": true
      },
      "result": {
        "files": 10160,
        "groups": 32,
        "verification": {
          "candidates": 160,
          "sampledFiles": 160,
          "sampleReadBytes": 1966080,
          "prefilteredFiles": 96,
          "fullHashFiles": 64,
          "fullReadBytes": 67108864
        },
        "hashFailures": 0,
        "partial": false
      },
      "progress": [
        {
          "seconds": 0.395322,
          "checked": 10160,
          "prechecked": 64,
          "phase": "正在快速排除不同内容"
        },
        {
          "seconds": 0.641312,
          "checked": 10160,
          "prechecked": 128,
          "phase": "正在快速排除不同内容"
        },
        {
          "seconds": 1.116442,
          "checked": 10160,
          "hashes": 64,
          "phase": "正在核对候选内容"
        }
      ]
    },
    {
      "label": "after-external-change",
      "feature": "duplicates",
      "reuse": true,
      "indexSeconds": 0.00087,
      "analysisSeconds": 1.201741,
      "totalSeconds": 1.202611,
      "wallIncludingDisposalSeconds": 1.207646,
      "disposalSeconds": 0.00222,
      "scans": 0,
      "journalQueries": 0,
      "journalReads": 0,
      "indexState": {
        "partial": false,
        "unreadable": 0,
        "journalUnresolved": 0,
        "syncMode": "baseline",
        "permissionDecision": "deferred",
        "journalAvailable": true
      },
      "result": {
        "files": 10160,
        "groups": 31,
        "verification": {
          "candidates": 160,
          "sampledFiles": 159,
          "sampleReadBytes": 1953792,
          "prefilteredFiles": 97,
          "fullHashFiles": 62,
          "fullReadBytes": 65011712
        },
        "hashFailures": 1,
        "partial": true
      },
      "progress": [
        {
          "seconds": 0.3847,
          "checked": 10160,
          "prechecked": 64,
          "phase": "正在快速排除不同内容"
        },
        {
          "seconds": 0.636323,
          "checked": 10160,
          "prechecked": 128,
          "phase": "正在快速排除不同内容"
        }
      ]
    }
  ],
  "correctness": {
    "actualMutableBytes": 2097152,
    "reused": {
      "files": 10160,
      "seesNewFile": false,
      "indexedMutableBytes": 32,
      "scans": 0,
      "journalQueries": 0,
      "journalReads": 0
    },
    "staleDuplicate": {
      "files": 10160,
      "groups": 31,
      "verification": {
        "candidates": 160,
        "sampledFiles": 159,
        "sampleReadBytes": 1953792,
        "prefilteredFiles": 97,
        "fullHashFiles": 62,
        "fullReadBytes": 65011712
      },
      "hashFailures": 1,
      "partial": true
    },
    "refreshed": {
      "files": 10161,
      "seesNewFile": true,
      "indexedMutableBytes": 2097152,
      "seconds": 0.443552,
      "scans": 0,
      "journalQueries": 1,
      "journalReads": 1
    }
  },
  "fallback": [
    {
      "label": "index-cold",
      "seconds": 0.600592,
      "scans": 1,
      "files": 10161
    },
    {
      "label": "warm-reuse",
      "seconds": 0.000351,
      "scans": 0,
      "files": 10161
    },
    {
      "label": "warm-no-reuse",
      "seconds": 0.672011,
      "scans": 1,
      "files": 10161
    },
    {
      "label": "warm-reuse-again",
      "seconds": 0.000292,
      "scans": 0,
      "files": 10161
    }
  ],
  "journalErrors": [],
  "observedSyncModes": [
    "baseline",
    "incremental"
  ],
  "sourceUnchanged": true,
  "sourceHashes": {
    "electron/scoped-runtime.js": "29f18db9e88dc6cb3afcf076fbc48926dd14d92857b9b8be137aae0ac5fe443a",
    "electron/unified-runtime.js": "08b5504fb7f95aa16a4dd5601ba25b9489f43da8365c455acb211411999a795e",
    "electron/unified-index.js": "73268f402da194c1743be3687c9ff27e819e2622c17954b55c5507cb67b682aa",
    "electron/unified-index-store.js": "b53f2dc3aa4301472b6a96b4873c908564366aecf578bf4ac091dc3ef816f0e5",
    "electron/unified-index-worker.js": "50bed01372c15f061eef8e4ca47fe948396a1a19f23518ef62727b5efada0503",
    "electron/unified-index-scan.js": "c43393368383eb42887aeeab50c377594cc0403a015a8ec60832207f234e300d",
    "electron/scoped-index-scan.js": "fd62c32a9bffe018ade89216b3d19a658a787b995b2933c2c07998fe9cc0789b",
    "electron/native-index-scan.js": "7e5f738a4ac44810b95b4b5026387978da34dd0224749ce429ea756015b8ab21",
    "electron/indexed-duplicates.js": "d0f92f51e5a9f1f02e13063fed4ed538159e6aebb8db9d1ea695a486c56ab59c",
    "electron/indexed-duplicates-worker.js": "c90475ba8de5f47bac529be98295e43610caa7b383f6e43ca98e9e8765f062ed",
    "electron/indexed-analysis-store.js": "24ea5763fc4d72cf71221eacd7a1def9e8255584b5a3cff823fa4179da539372",
    "electron/large-file-manager.js": "741c236cb572e5a4f6db06c1366bb40ef918ee2c35a19107a4522867eab5001d",
    "electron/advanced-tools.js": "832e8c493c8d03f7fdf683435d88c3faaff0df366459be4c541a35087d253d74",
    "electron/file-operation-guard.js": "b69a354053abaeee1bef2e167182cfa484bf92ba2cb1cc87f4389372213f043b",
    "electron/file-read-session.js": "bbd3847820a728ab51390ea58db87f925431d7b0629be62a1b18271cfe357fb0",
    "electron/file-read-worker.js": "561fbe03125c29f12d98d57a517a27b6d8cc98494ff94987a89ab1a651ea9996",
    "electron/file-action-policy.js": "e3f6ad38f09977d6bb9502096a84bcf905c6d2e878eba5271f5e05ba20f745a4",
    "electron/unified-index-sync.js": "ba2b80e3d4ccbca274664ad7d840837970942f9ea7920144d1c43a67eff967b2",
    "electron/native-index-reader.cs": "eac3a60c78710948c53eb819cd28c52516f480987dc9eb3166dbb4f52da2d56b"
  }
}
```

## 主线入口（报告生成时只读快照）

- electron/main.js:454：`return await unifiedIndex.run({ label: '空间统计', owner: event.sender.id, root, scopes: [root], signal: session.controller.signal, onProgress: sendProgress }, async (indexed, taskSignal) => {`
- electron/main.js:609：`const result = await unifiedIndex.run({ label: '搜索', owner: event.sender.id, root, scopes, signal: session.controller.signal, reuse: true,`
- electron/main.js:924：`return unifiedIndex.run({ label: '大文件', owner: event.sender.id, root, scopes: [root], signal, reuse: true,`
- electron/main.js:940：`const result = await unifiedIndex.run({ label: '重复文件', owner: event.sender.id, root, scopes: [root], signal, reuse: true,`

测量核心源码哈希在上方sourceHashes；测量前后完全一致=true。生产源码未修改，未commit/push/deliver。
