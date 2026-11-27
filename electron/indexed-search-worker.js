const { parentPort, workerData } = require('node:worker_threads')
const { indexReader } = require('./unified-index-store')
const { analysisWriter } = require('./indexed-analysis-store')

function run() {
  const writer = analysisWriter(workerData.filename, 'search')
  let finished = false, checked = 0, unreadable = 0, skippedDirectories = 0, found = 0, filteredBySize = 0
  try {
    for (const [index, { target, snapshot }] of workerData.scopes.entries()) {
      const reader = indexReader(snapshot.filename), total = Math.max(0, Number(snapshot.state.files) || 0), previous = checked
      unreadable += snapshot.state.unreadable || 0; skippedDirectories += snapshot.state.linksSkipped || 0
      writer.scope(index + 1, snapshot)
      let lastBeat = Date.now()
      try {
        for (const row of reader.searchFiles(target, { query: workerData.query, batch: 16000, yieldProgress: true })) {
          if (row.batchComplete) {
            checked = previous + row.scanned
            if (Date.now() - lastBeat >= 200) {
              lastBeat = Date.now()
              parentPort.postMessage({ type: 'progress', value: { checked, found, workDone: row.scanned, workTotal: total, phase: '正在搜索文件', items: [] } })
            }
            continue
          }
          found++
          if (row.bytes < workerData.minBytes) { filteredBySize++; continue }
          writer.add(index + 1, row.id, row.bytes)
        }
      } finally { reader.close() }
    }
    parentPort.postMessage({ type: 'progress', value: { checked, found, phase: '正在整理搜索结果', items: [] } })
    writer.finish(); finished = true
    return { checked, unreadable, skippedDirectories, found, filteredBySize }
  } finally { if (!finished) { try { writer.close() } catch {} } }
}
try { parentPort.postMessage({ type: 'done', result: run() }) }
catch (error) { parentPort.postMessage({ type: 'error', message: error.message }) }
