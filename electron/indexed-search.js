const path = require('node:path')
const { Worker } = require('node:worker_threads')
const { createFileReadSession } = require('./file-read-session')
const { unifiedRuntime, volumeRoot } = require('./unified-runtime')
const { fileListRow } = require('./file-list-row')

function searchInWorker(data, signal, progress) {
  if (signal?.aborted) return Promise.reject(Object.assign(Error('搜索已停止。'), { code: 'ABORT_ERR' }))
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'indexed-search-worker.js'), { workerData: data })
    let result, error, aborted = false
    const abort = () => { aborted = true; worker.terminate().catch(() => {}) }
    signal?.addEventListener?.('abort', abort, { once: true })
    if (signal?.aborted) abort()
    worker.on('message', value => {
      if (value.type === 'progress') { try { progress(value.value) } catch {} }
      else if (value.type === 'done') result = value.result
      else if (value.type === 'error') error = Error(value.message)
    })
    worker.on('error', value => { error = value })
    worker.on('exit', code => {
      signal?.removeEventListener?.('abort', abort)
      if (aborted) reject(Object.assign(Error('搜索已停止。'), { code: 'ABORT_ERR' }))
      else if (error || code !== 0 || !result) reject(error || Error('搜索记录未能完成。'))
      else resolve(result)
    })
  })
}

async function searchIndexed(roots, query, filters, { signal, progress, softwareSearch, fileContext }) {
  const index = unifiedRuntime(), filename = await index.analysisFile()
  const releases = []
  let pageSession, disposal
  let checked = 0, unreadable = 0, skippedDirectories = 0, found = 0, filteredBySize = 0, partial = false
  const minBytes = filters.minFileMB * 1024 ** 2
  const check = () => { if (signal?.aborted) throw Object.assign(Error('搜索已停止。'), { code: 'ABORT_ERR' }) }
  try {
    const scopes = []
    for (const target of roots) {
      check()
      const snapshot = await require('./unified-runtime').waitForIndex(index, volumeRoot(target), signal)
      releases.push(index.retain(snapshot))
      partial ||= Boolean(snapshot.state.partial)
      scopes.push({ target, snapshot })
    }
    const cacheDir = typeof index.derivedCacheDir === 'function' ? index.derivedCacheDir() : ''
    const softwarePromise = filters.kind === 'file' ? Promise.resolve(null) : Promise.resolve().then(() => softwareSearch())
    softwarePromise.catch(() => {})
    const [fileResult, software] = await Promise.all([
      searchInWorker({ filename, scopes, query, minBytes, cacheDir }, signal, progress),
      softwarePromise
    ])
    if (cacheDir && query) {
      try {
        const { snapshotStamp, scheduleFtsBuild } = require('./search-fts-cache')
        const { indexReader } = require('./unified-index-store')
        for (const { snapshot } of scopes) {
          if ((snapshot.state?.files || 0) >= 50000) {
            const reader = indexReader(snapshot.filename)
            let stamp = ''
            try { stamp = snapshotStamp(snapshot.filename, reader.dataVersion()) } finally { reader.close() }
            if (stamp) scheduleFtsBuild(cacheDir, snapshot.filename, stamp)
          }
        }
      } catch {}
    }
    ;({ checked, unreadable, skippedDirectories, found, filteredBySize } = fileResult)
    check()
    progress({ checked, found, phase: '正在整理搜索结果', items: [] })
    pageSession = createFileReadSession({ analysisFilename: filename }, { signal, timeoutMs: 0 })
    if (software?.items?.length) {
      const records = software.items.map(({ uninstallCommand, icon, iconDataUrl, ...record }) => record)
      await pageSession.request('analysis-add-software', { items: records })
    }
    check()
    const filesOnly = !software?.items?.length
    const loadPage = async (offset = 0, ascending = false, kind = filters.kind) => {
      if (disposal || signal?.aborted) throw Error('搜索结果已失效，请重新查找。')
      if (filesOnly && kind === 'software') return { items: [], total: 0, offset, limit: 50 }
      const [loaded, context] = await Promise.all([
        pageSession.request('analysis-page', { offset, limit: 50, ascending, kind: filesOnly && kind === 'file' ? 'all' : kind }),
        fileContext()
      ])
      return { ...loaded, items: loaded.items.map(item => item.kind === 'software' ? item : fileListRow(item, context)) }
    }
    const first = await loadPage()
    return { ...first, checked, unreadable, skippedDirectories, filteredBySize, filters, source: 'unified', paged: true,
      partial: Boolean(partial || unreadable || software?.partial), stopReason: '', maxDurationMs: null, maxResults: null,
      softwareError: software?.softwareError || '', unknownSoftwareSizes: software?.unknownSoftwareSizes || 0, incompleteSoftwareSizes: software?.incompleteSoftwareSizes || 0,
      searchedRoots: roots, loadPage, dispose: () => disposal ||= (async () => { await pageSession.dispose(); await index.removeAnalysis(filename) })() }
  } catch (error) {
    await pageSession?.dispose().catch(() => {})
    await index.removeAnalysis(filename).catch(() => {})
    throw error
  } finally { for (const release of releases) release() }
}
module.exports = { searchIndexed }
