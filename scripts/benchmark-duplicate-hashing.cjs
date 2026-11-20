const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const Module = require('node:module')
const { hashFileSnapshot, fileIdentity, statTimeMs } = require('../electron/file-operation-guard')
const { createUnifiedIndex } = require('../electron/unified-index')
const { configureUnifiedRuntime } = require('../electron/unified-runtime')
const { buildIndex } = require('../electron/unified-index-scan')

async function main() {
  const count = Number(process.argv[2] || 120)
  if (!Number.isSafeInteger(count) || count < 10 || count > 1000) throw Error('样本数须为 10 到 1000。')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-hash-benchmark-'))
  let index
  try {
    const root = path.join(base, 'fixture', 'nested'); await fs.mkdir(root, { recursive: true })
    const body = Buffer.alloc(8192, 0x61), expected = createHash('sha256').update(body).digest('hex')
    const items = []
    for (let i = 0; i < count; i++) {
      const target = path.join(root, `file-${i}.tmp`); await fs.writeFile(target, body)
      const stat = await fs.lstat(target, { bigint: true })
      items.push({ path: target, bytes: Number(stat.size), mtimeMs: statTimeMs(stat), mtimeNs: String(stat.mtimeNs), ctimeNs: String(stat.ctimeNs), fileIdentity: fileIdentity(stat) })
    }
    await hashFileSnapshot(items[0])
    const runs = []
    for (const concurrency of [1, 4, 8, 4, 1]) {
      let next = 0, completed = 0
      const started = performance.now()
      await Promise.all(Array.from({ length: concurrency }, async () => {
        while (next < items.length) {
          const item = items[next++], result = await hashFileSnapshot(item)
          assert.equal(result.hash, expected); assert.equal(result.readBytes, body.length); completed++
        }
      }))
      runs.push({ concurrency, elapsedMs: Math.round(performance.now() - started), completed })
    }
    index = createUnifiedIndex({ directory: path.join(base, 'records'), scan: (target, filename) => buildIndex(target, filename, { probe: async () => ({ allowed: true }) }) })
    configureUnifiedRuntime(index); await index.ensure(root)
    const modulePath = path.resolve(__dirname, '../electron/indexed-duplicates.js'), source = await fs.readFile(modulePath, 'utf8')
    assert.ok(source.includes('const HASH_CONCURRENCY = 4,'))
    const serialModule = new Module(modulePath, module); serialModule.filename = modulePath; serialModule.paths = Module._nodeModulePaths(path.dirname(modulePath))
    serialModule._compile(source.replace('const HASH_CONCURRENCY = 4,', 'const HASH_CONCURRENCY = 1,'), modulePath)
    const implementations = { serial: serialModule.exports.findIndexedDuplicates, concurrent: require(modulePath).findIndexedDuplicates }
    const fullRuns = []
    for (const mode of ['serial', 'concurrent', 'concurrent', 'serial']) {
      const started = performance.now(), result = await implementations[mode]([root])
      try {
        assert.equal(result.total, 1); assert.equal(result.groups[0].count, count); assert.equal(result.groups[0].hash, expected)
        assert.equal(result.verification.fullHashFiles, count); assert.equal(result.partial, false)
        fullRuns.push({ mode, elapsedMs: Math.round(performance.now() - started) })
      } finally { await result.dispose() }
    }
    for (const item of items) assert.equal((await fs.stat(item.path)).size, body.length)
    console.log(JSON.stringify({ syntheticOnly: true, warmFilesystemCache: true, files: count, bytesPerFile: body.length, hashRuns: runs, fullRuns, passed: true }))
  } finally {
    configureUnifiedRuntime(null); await index?.dispose()
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-hash-benchmark-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
