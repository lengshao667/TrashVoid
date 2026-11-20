const { parentPort, workerData } = require('node:worker_threads')
const fs = require('node:fs/promises')
// Windows worker environments are case-sensitive, unlike the main thread.
for (const [name, value] of Object.entries(workerData.cleanupEnvironment || {})) if (typeof value === 'string') process.env[name] = value
const { setInstalledSoftwareLocations } = require('./installed-software-index')
const { setStorageRoots } = require('./cloud-storage')
setInstalledSoftwareLocations(workerData.installedSoftware)
setStorageRoots(workerData.storageRoots)
let reader, pageCursor, analysisReader
parentPort.on('message', async ({ id, operation, input }) => {
  try {
    let result
    if (operation === 'measure' && workerData.indexFilename) {
      reader ||= require('./unified-index-store').indexReader(workerData.indexFilename)
      result = reader.measure(input)
    } else if (operation === 'page' && workerData.indexFilename) {
      reader ||= require('./unified-index-store').indexReader(workerData.indexFilename)
      const offset = Number.isSafeInteger(input.offset) && input.offset >= 0 ? input.offset : 0
      const limit = Math.max(1, Math.min(200, Number.isSafeInteger(input.limit) ? input.limit : 50))
      let version = reader.dataVersion()
      if (pageCursor && pageCursor.target === input.target && pageCursor.version === version && pageCursor.limit === limit && pageCursor.nextOffset === offset) {
        result = reader.nextPage(input.target, { offset, limit, total: pageCursor.total, afterBytes: pageCursor.lastBytes, afterId: pageCursor.lastId })
      } else if (pageCursor && pageCursor.target === input.target && pageCursor.version === version && pageCursor.limit === limit && offset + limit === pageCursor.offset) {
        result = reader.previousPage(input.target, { offset, limit, total: pageCursor.total, beforeBytes: pageCursor.firstBytes, beforeId: pageCursor.firstId })
      } else result = reader.page(input.target, { offset, limit })
      if (reader.dataVersion() !== version) { result = reader.page(input.target, { offset, limit }); version = reader.dataVersion() }
      const first = result.items[0], last = result.items.at(-1), firstId = Number(first?.id), lastId = Number(last?.id)
      pageCursor = first && last && Number.isSafeInteger(firstId) && Number.isSafeInteger(lastId) && Number.isSafeInteger(first.bytes) && Number.isSafeInteger(last.bytes)
        ? { target: input.target, version, limit, offset, nextOffset: offset + result.items.length, total: result.total, firstBytes: first.bytes, firstId, lastBytes: last.bytes, lastId } : null
    } else if (operation === 'analysis-build-cleanup' && workerData.analysisFilename && !analysisReader) {
      result = await require('./indexed-cleanup').buildIndexedCleanupCore(workerData.analysisFilename, input.measurements, input.snapshot, null, input.exclusions,
        value => parentPort.postMessage({ type: 'progress', value }))
    } else if (operation === 'analysis-add-software' && workerData.analysisFilename && !analysisReader) {
      const db = require('./indexed-analysis-store').openAnalysis(workerData.analysisFilename, { readOnly: false })
      try {
        const add = db.prepare('INSERT INTO refs(scope,file,bytes,type,payload,grouping) VALUES(NULL,NULL,?,?,?,NULL)')
        db.exec('BEGIN')
        for (const item of input.items) add.run(item.bytes ?? null, 'software', JSON.stringify(item))
        db.exec('COMMIT')
      } catch (error) { try { db.exec('ROLLBACK') } catch {}; throw error }
      finally { db.close() }
      result = input.items.length
    } else if (operation === 'analysis-page' && workerData.analysisFilename) {
      analysisReader ||= require('./indexed-analysis-store').createAnalysisPageReader(workerData.analysisFilename)
      result = analysisReader.page(input)
    } else if (operation === 'recognize' && !workerData.indexFilename && !workerData.analysisFilename) {
      const stat = await fs.lstat(input.target)
      if (!require('./identity-metadata').sameMetadata(stat, input.expectedMetadata)) throw Error('文件在检查期间发生变化，请重新查看。')
      const { stat: ignored, ...recognized } = await require('./recognition-engine').inspectRecognition(input.target, { ...input.options, expectedStat: stat })
      result = recognized
    } else throw Error('不支持的读取请求。')
    parentPort.postMessage({ id, result })
  } catch (error) { parentPort.postMessage({ id, error: error.message, code: error.code }) }
})
