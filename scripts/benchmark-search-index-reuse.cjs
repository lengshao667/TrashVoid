const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path')
const assert = require('node:assert/strict'), Module = require('node:module')
const modulePath = path.resolve(__dirname, '../electron/indexed-analysis-store.js')
const { indexWriter } = require('../electron/unified-index-store')
function load(source) {
  const module = new Module(modulePath), original = Module.createRequire(modulePath)
  module.filename = modulePath; module.paths = Module._nodeModulePaths(path.dirname(modulePath)); module.require = original
  module._compile(source, modulePath); return module.exports
}
async function main() {
  const count = Number(process.argv[2] || 200000)
  if (!Number.isSafeInteger(count) || count < 1000 || count > 1000000) throw Error('Invalid sample count')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-search-index-reuse-'))
  try {
    const source = (await fs.readFile(modulePath, 'utf8')).replace(/\r\n/g, '\n')
    const changes = [
      ["if (!(kind === 'search' && deferSearchIndexes)) db.exec('CREATE INDEX result_size ON refs(bytes,id)')", "if (kind !== 'search') db.exec('CREATE INDEX result_size ON refs(bytes,id)')"],
      ["CREATE INDEX result_size ON refs(bytes,id); CREATE INDEX search_order_desc ON refs((bytes IS NULL),bytes DESC,id,type)", "CREATE INDEX search_order_desc ON refs((bytes IS NULL),bytes DESC,id,type)"],
      ["add(`bytes IS NULL AND id${backwards ? '<' : '>'}?`", "add(`(bytes IS NULL)=1 AND bytes IS NULL AND id${backwards ? '<' : '>'}?`"],
      ["add(`bytes=? AND id${backwards ? '<' : '>'}?`", "add(`(bytes IS NULL)=0 AND bytes=? AND id${backwards ? '<' : '>'}?`"],
      ["add('bytes IS NULL', [], 'id ASC')", "add('(bytes IS NULL)=1 AND bytes IS NULL', [], 'id ASC')"]
    ]
    let baseline = source
    for (const [before, after] of changes) { assert.ok(baseline.includes(after), after); baseline = baseline.replace(after, before) }
    const engines = { baseline: load(baseline), candidate: load(source) }
    const root = path.join(base, 'data'), snapshot = path.join(base, 'snapshot-11111111-1111-1111-1111-111111111111.sqlite')
    const stat = { size: 7n, dev: 1n, ino: 1n, nlink: 1n, mtimeNs: 1n, ctimeNs: 1n, birthtimeNs: 1n }
    const index = indexWriter(snapshot), folder = index.directory(root, stat)
    index.file(path.join(root, 'fixture.txt'), stat, folder); index.finish({ root, files: 1 })
    let expected = new Map(); const runs = []
    for (const mode of ['baseline', 'candidate', 'candidate', 'baseline']) {
      const filename = path.join(base, `analysis-${runs.length}.sqlite`), writer = engines[mode].analysisWriter(filename, 'search')
      writer.scope(1, { filename: snapshot, root })
      for (let i = 0; i < count; i++) writer.add(i % 5 ? 1 : null, i % 5 ? 1 : null, i % 11 ? i % 1000 : null, i % 5 ? 'file' : 'software', i % 5 ? null : { id: `app-${i}`, kind: 'software' })
      const start = performance.now(); writer.finish(); const indexMs = Math.round(performance.now() - start)
      const bytes = (await fs.stat(filename)).size, reader = engines[mode].createAnalysisPageReader(filename)
      const started = performance.now()
      try {
        for (const kind of ['all', 'file', 'software']) for (const ascending of [false, true]) {
          const total = kind === 'all' ? count : kind === 'file' ? count - Math.ceil(count / 5) : Math.ceil(count / 5)
          for (const offset of [0, Math.floor(total / 2), Math.max(0, total - 101)]) {
            for (const delta of [0, 50, 100, 50, 0]) {
              const options = { kind, ascending, limit: 50, offset: offset + delta }, page = reader.page(options)
              const key = JSON.stringify(options)
              if (expected.has(key)) assert.deepEqual(page, expected.get(key)); else expected.set(key, page)
            }
          }
        }
      } finally { reader.close() }
      runs.push({ mode, indexMs, bytes, pagesMs: Math.round(performance.now() - started) })
    }
    console.log(JSON.stringify({ syntheticOnly: true, records: count, pagesIdentical: true, runs }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-search-index-reuse-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
