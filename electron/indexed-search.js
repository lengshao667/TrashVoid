const { indexReader } = require('./unified-index-store')
const { analysisWriter, analysisPage } = require('./indexed-analysis-store')
const { unifiedRuntime, volumeRoot } = require('./unified-runtime')
const { explainAdvancedFile } = require('./advanced-tools')
const { fileActionPolicy } = require('./file-action-policy')
const { enrichRecognitionRows } = require('./recognition-engine')

async function searchIndexed(roots, query, filters, { signal, progress, softwareSearch, fileContext }) {
  const index = unifiedRuntime(), filename = await index.analysisFile()
  const writer = analysisWriter(filename, 'search')
  const releases = []
  let finished = false, checked = 0, unreadable = 0, skippedDirectories = 0, found = 0, filteredBySize = 0
  const check = () => { if (signal?.aborted) throw Object.assign(Error('搜索已停止。'), { code: 'ABORT_ERR' }) }
  try {
    let scopeId = 0
    for (const target of roots) {
      check()
      const snapshot = await require('./unified-runtime').waitForIndex(index, volumeRoot(target), signal), reader = indexReader(snapshot.filename)
      releases.push(index.retain(snapshot))
      writer.scope(++scopeId, snapshot)
      try {
        checked += snapshot.state.files; unreadable += snapshot.state.unreadable; skippedDirectories += snapshot.state.linksSkipped
        const before = found, nameMatches = reader.page(target, { query, limit: 1 }).total
        for (const row of reader.references(target, { query, minBytes: filters.minFileMB * 1024 ** 2 })) {
          check(); writer.add(scopeId, row.id, row.bytes); found++
          if (found % 256 === 0) {
            progress({ checked, found, phase: '正在从完整清单查询文件', items: [] })
            await new Promise(resolve => setImmediate(resolve))
          }
        }
        filteredBySize += Math.max(0, nameMatches - (found - before))
      } finally { reader.close() }
    }
    check()
    const software = filters.kind === 'file' ? null : await softwareSearch()
    for (const item of software?.items || []) {
      const { uninstallCommand, icon, iconDataUrl, ...record } = item
      writer.add(null, null, item.bytes ?? null, 'software', record); found++
    }
    check(); writer.finish(); finished = true
    const loadPage = async (offset = 0, ascending = false, kind = filters.kind) => {
      const loaded = analysisPage(filename, { offset, limit: 50, ascending, kind })
      const context = await fileContext()
      const original = loaded.items.map(item => item.kind === 'software' ? item : ({ ...item, ...explainAdvancedFile(item.path), ...fileActionPolicy({ ...item, ...explainAdvancedFile(item.path) }, context) }))
      const recognized = await enrichRecognitionRows(original)
      return { ...loaded, items: recognized.map((item, i) => item.kind === 'software' ? item : ({ ...item, ...fileActionPolicy(item, context), canDelete: original[i].canDelete === true && fileActionPolicy(item, context).canDelete })) }
    }
    const first = await loadPage()
    return { ...first, checked, unreadable, skippedDirectories, filteredBySize, filters, source: 'unified', paged: true,
      partial: Boolean(unreadable || software?.partial), stopReason: '', maxDurationMs: null, maxResults: null,
      softwareError: software?.softwareError || '', unknownSoftwareSizes: software?.unknownSoftwareSizes || 0, incompleteSoftwareSizes: software?.incompleteSoftwareSizes || 0,
      searchedRoots: roots, loadPage, dispose: () => index.removeAnalysis(filename) }
  } catch (error) {
    if (!finished) { try { writer.close() } catch {} }
    await index.removeAnalysis(filename).catch(() => {})
    throw error
  } finally { for (const release of releases) release() }
}
module.exports = { searchIndexed }
