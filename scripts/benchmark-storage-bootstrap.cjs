const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path')
const assert = require('node:assert/strict'), Module = require('node:module')
const filename = path.resolve(__dirname, '../electron/file-storage-state.js')
function load(source, overrides = {}) {
  const instance = new Module(filename, module), original = Module.createRequire(filename)
  instance.filename = filename; instance.paths = Module._nodeModulePaths(path.dirname(filename)); instance.require = id => Object.hasOwn(overrides, id) ? overrides[id] : original(id)
  instance._compile(source, filename); return instance.exports
}
async function main() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-storage-bootstrap-'))
  try {
    const source = (await fs.readFile(filename, 'utf8')).replace(/\r\n/g, '\n')
    const sync = require('node:fs'), withoutAssembly = { ...sync, readFileSync: (target, ...args) => String(target).endsWith('storage-probe-precompiled.json')
      ? (() => { throw Object.assign(Error('benchmark source-only mode'), { code: 'ENOENT' }) })() : sync.readFileSync(target, ...args) }
    const dir = path.join(base, 'data'), link = path.join(base, 'link'), file = path.join(dir, 'file.txt')
    await fs.mkdir(dir); await fs.writeFile(file, 'sample'); await fs.symlink(dir, link, 'junction')
    const inputs = [dir, file, path.join(dir, 'missing'), path.join(link, 'file.txt')], runs = []
    let expected
    for (const mode of ['source','compiled','compiled','source','compiled','source']) {
      const probe = load(source, mode === 'source' ? { 'node:fs': withoutAssembly } : {}), start = performance.now()
      const rows = await probe.readWindowsPathStates(inputs)
      const elapsedMs = Math.round(performance.now() - start)
      expected ||= rows; assert.deepEqual(rows, expected)
      assert.deepEqual(rows.map(row => row.state), ['local','local','unreadable','reparse'])
      runs.push({ mode, elapsedMs })
    }
    console.log(JSON.stringify({ syntheticOnly: true, warmFilesystemCache: true, exactResultsMatch: true, runs }))
  } finally {
    assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-storage-bootstrap-'))
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
