const test = require('node:test')
const assert = require('node:assert/strict')
const { completedReport } = require('./completed-report')

function provider(field, rows, extra = {}) {
  return { total: rows.length, scopes: ['C:\\Chosen'], scannedAt: '2026-10-23T00:00:00Z', partial: false,
    assertCurrent: () => {}, loadPage: async offset => ({ total: rows.length, [field]: rows.slice(offset, offset + 50) }), ...extra }
}
test('Reports consume every completed page and every copy page, without a scan callback', async () => {
  const large = provider('items', Array.from({ length: 123 }, (_, i) => ({ id: String(i), name: `${i}.tmp`, path: `C:\\Chosen\\${i}.tmp`, bytes: i + 1 })))
  const copies = Array.from({ length: 131 }, (_, i) => ({ id: 'copy-' + i, path: `C:\\Chosen\\copy-${i}` }))
  const group = { id: 'group', name: 'sample', count: copies.length, bytes: 7, copies: copies.slice(0, 50) }
  const duplicates = provider('groups', [group], { loadCopies: async (_id, offset) => ({ total: copies.length, copies: copies.slice(offset, offset + 50) }) })
  const report = await completedReport('C:', { large, duplicates })
  assert.equal(report.largeFiles.length, 123); assert.equal(report.largeFiles.at(-1).bytes, 123)
  assert.equal(report.duplicates[0].files.length, 131); assert.equal(report.duplicates[0].files.at(-1), copies.at(-1).path)
  assert.equal(report.analysis.largeFiles.total, 123); assert.equal(report.source, 'completed-scoped-results')
})
test('Never-run and completed-empty results remain distinguishable', async () => {
  await assert.rejects(completedReport('C:'), /暂无已完成/)
  const report = await completedReport('C:', { large: provider('items', []) })
  assert.equal(report.analysis.largeFiles.available, true); assert.equal(report.analysis.largeFiles.total, 0)
  assert.equal(report.analysis.duplicates.available, false); assert.equal(report.analysis.duplicates.total, null)
})
test('Report-only copy pages retain completeness checks without requesting file explanations', async () => {
  const copies = Array.from({ length: 101 }, (_, i) => ({ id: 'copy-' + i, path: `C:\\Chosen\\copy-${i}` }))
  const group = { id: 'group', name: 'sample', count: copies.length, bytes: 7 }
  const offsets = [], duplicates = provider('groups', [group], {
    loadCopies: () => assert.fail('report must use the lightweight reader'),
    loadReportCopies: async (_id, offset) => { offsets.push(offset); return { total: copies.length, copies: copies.slice(offset, offset + 50) } }
  })
  assert.deepEqual((await completedReport('C:', { duplicates })).duplicates[0].files, copies.map(copy => copy.path))
  assert.deepEqual(offsets, [0, 50, 100])
  duplicates.loadReportCopies = async () => ({ total: copies.length, copies: [] })
  await assert.rejects(completedReport('C:', { duplicates }), /不完整/)
})
test('Changed totals, short pages and duplicate pages fail rather than quietly truncate an export', async () => {
  await assert.rejects(completedReport('C:', { large: provider('items', [], { total: 80 }) }), /不完整/)
  await assert.rejects(completedReport('C:', { large: provider('items', [{ id: 'a' }], { total: 80 }) }), /变化/)
  const repeated = provider('items', [], { total: 2, loadPage: async () => ({ total: 2, items: [{ id: 'same' }] }) })
  await assert.rejects(completedReport('C:', { large: repeated }), /分页重复/)
})
test('Generation invalidation and cancellation discard the entire report', async () => {
  const controller = new AbortController(), cancelled = provider('items', [{ id: 'one' }], { loadPage: async () => { controller.abort(); return { total: 1, items: [{ id: 'one' }] } } })
  await assert.rejects(completedReport('C:', { large: cancelled, signal: controller.signal }), { code: 'ABORT_ERR' })
  let current = true
  const changed = provider('items', [{ id: 'one' }], { assertCurrent: () => { if (!current) throw Error('expired fixture') },
    loadPage: async () => { current = false; return { total: 1, items: [{ id: 'one' }] } } })
  await assert.rejects(completedReport('C:', { large: changed }), /expired/)
})
test('Report reader closes on success, cancellation and page failure', async () => {
  for (const mode of ['success', 'cancel', 'failure']) {
    let closed = 0
    const controller = new AbortController(), group = { id: 'group', count: 1, bytes: 1 }
    const duplicates = provider('groups', [group], { openReportCopies: () => ({
      page: () => { if (mode === 'cancel') controller.abort(); if (mode === 'failure') throw Error('reader failed'); return { total: 1, copies: [{ id: 'one', path: 'C:\\Chosen\\one' }] } },
      close: () => { closed++ }
    }) })
    const pending = completedReport('C:', { duplicates, signal: controller.signal })
    if (mode === 'success') assert.equal((await pending).duplicates[0].files.length, 1)
    else await assert.rejects(pending, mode === 'cancel' ? { code: 'ABORT_ERR' } : /reader failed/)
    assert.equal(closed, 1, mode)
  }
})

test('Large-file manager exports from the start of its saved result, not the last displayed page, and enforces ownership', async () => {
  const { createLargeFileManager } = require('./large-file-manager')
  let scans = 0
  const rows = Array.from({ length: 123 }, (_, i) => ({ id: String(i), name: `${i}.tmp`, path: `C:\\Chosen\\${i}.tmp`, bytes: i + 1 }))
  const manager = createLargeFileManager({ findLargeFiles: async () => { scans++; return { items: rows.slice(0, 50), total: rows.length,
    loadPage: async offset => ({ total: rows.length, items: rows.slice(offset, offset + 50) }) } }, listRegisteredApps: async () => [], listExclusions: async () => [] })
  const result = await manager.find('C:', 7, { roots: ['C:\\Chosen'] })
  await manager.page(result.token, 100, 7)
  assert.equal(manager.completed(8, 'C:'), null); assert.equal(manager.completed(7, 'D:'), null)
  const large = manager.completed(7, 'C:'), report = await completedReport('C:', { large })
  assert.equal(report.largeFiles.length, 123); assert.equal(report.largeFiles[0].id, '0'); assert.equal(scans, 1)
  manager.clear()
  await assert.rejects(completedReport('C:', { large }), /失效/)
  assert.equal(scans, 1)
})

test('CSV treats formula-like untrusted names as text and quotes CR, LF and embedded quotes', async () => {
  const { escapeCsv } = await import('../src/utils/report-export.mjs')
  for (const value of ['=1+1', '+1+1', '-1+1', '@SUM(1)', ' \t=1', '\uFEFF=1']) assert.equal(escapeCsv(value), "'" + value)
  assert.equal(escapeCsv(-2), '-2')
  assert.equal(escapeCsv('line\rreturn'), '"line\rreturn"')
  assert.equal(escapeCsv('a,"b"'), '"a,""b"""')
  assert.equal(escapeCsv('C:\\Chosen\\file.tmp'), 'C:\\Chosen\\file.tmp')
})
