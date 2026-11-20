async function collectPages(loadPage, field, total, assertCurrent, signal) {
  if (!Number.isSafeInteger(total) || total < 0) throw Error('分析结果数量无效，未生成报告。')
  const rows = [], ids = new Set()
  do {
    if (signal?.aborted) throw Object.assign(Error('报告导出已停止。'), { code: 'ABORT_ERR' })
    assertCurrent()
    const page = await loadPage(rows.length)
    assertCurrent()
    if (page.total !== total || !Array.isArray(page[field]) || rows.length + page[field].length > total || !page[field].length && rows.length < total) throw Error('分析结果已变化或不完整，未生成报告。')
    for (const row of page[field]) {
      const id = row.id || row.path
      if (!id || ids.has(id)) throw Error('分析结果分页重复，未生成报告。')
      ids.add(id); rows.push(row)
    }
    await new Promise(resolve => setImmediate(resolve))
  } while (rows.length < total)
  if (signal?.aborted) throw Object.assign(Error('报告导出已停止。'), { code: 'ABORT_ERR' })
  assertCurrent()
  return rows
}

async function completedReport(drive, { large = null, duplicates = null, signal } = {}) {
  if (!large && !duplicates) throw Error('暂无已完成的分析结果。请先在大文件或重复文件页面选择范围并扫描，导出不会重新扫描。')
  const largeRows = large ? await collectPages(large.loadPage, 'items', large.total, large.assertCurrent, signal) : []
  const groups = duplicates ? await collectPages(duplicates.loadPage, 'groups', duplicates.total, duplicates.assertCurrent, signal) : []
  const copies = []
  const session = groups.length && duplicates.openReportCopies ? duplicates.openReportCopies() : null
  try { for (const group of groups) {
    const loadCopies = session ? session.page : duplicates.loadReportCopies || duplicates.loadCopies
    const rows = loadCopies
      ? await collectPages(offset => loadCopies(group.id, offset), 'copies', group.count, duplicates.assertCurrent, signal)
      : group.copies
    if (!Array.isArray(rows) || rows.length !== group.count) throw Error('重复文件副本未列全，未生成报告。')
    copies.push({ id: group.id, name: group.name, bytes: group.bytes, sizeGb: group.bytes / 1024 ** 3,
      count: rows.length, reclaimableBytes: group.reclaimableBytes, files: rows.map(row => row.path), plainSummary: group.plainSummary })
  } } finally { session?.close() }
  large?.assertCurrent(); duplicates?.assertCurrent()
  const metadata = value => value ? { available: true, scopes: value.scopes, scannedAt: value.scannedAt, partial: value.partial, total: value.total }
    : { available: false, scopes: [], scannedAt: null, partial: null, total: null }
  return { drive, generatedAt: new Date().toISOString(), source: 'completed-scoped-results',
    largeFiles: largeRows.map(row => ({ id: row.id, name: row.name, path: row.path, bytes: row.bytes, sizeGb: row.bytes / 1024 ** 3, plainSummary: row.plainSummary })),
    duplicates: copies, analysis: { largeFiles: metadata(large), duplicates: metadata(duplicates) } }
}

module.exports = { completedReport, collectPages }
