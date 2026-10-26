const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { implementation, captureBaseline, verifyBaseline } = require('../scripts/benchmark-first-index.cjs')

test('A baseline executes its own frozen native loader, C# source and transitive dependency', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'qa-scan-baseline-')), project = path.join(base, 'project')
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('qa-scan-baseline-')); await fs.rm(base, { recursive: true, force: true }) })
  await fs.mkdir(path.join(project, 'electron'), { recursive: true })
  for (const [name, text] of Object.entries({
    'file-storage-state.js': 'module.exports = {}', 'unified-index-store.js': 'module.exports = {}',
    'unified-index-scan.js': 'exports.buildIndex = () => require("./native-index-scan").read()',
    'native-index-scan.js': 'exports.read = () => require("node:fs").readFileSync(require("node:path").join(__dirname,"native-index-reader.cs"),"utf8") + require("./extra")',
    'native-index-reader.cs': 'original C#', 'extra.js': 'module.exports = "original dependency"'
  })) await fs.writeFile(path.join(project, 'electron', name), text)
  const { manifest } = await captureBaseline(project, base)
  await fs.writeFile(path.join(project, 'electron', 'native-index-reader.cs'), 'changed C#')
  await fs.writeFile(path.join(project, 'electron', 'extra.js'), 'module.exports = "changed dependency"')
  const before = implementation({}, manifest.snapshotDirectory), after = implementation({}, project)
  assert.equal(before.scan(), 'original C#original dependency')
  assert.equal(after.scan(), 'changed C#changed dependency')
  await verifyBaseline(manifest)
  await fs.writeFile(path.join(manifest.snapshotDirectory, 'electron', 'native-index-reader.cs'), 'tampered snapshot')
  await assert.rejects(verifyBaseline(manifest), /Frozen source files changed/)
})

test('Legacy partial captures cannot silently become a native pre/post comparison', async () => {
  await assert.rejects(verifyBaseline({ kind: 'TV-first-index-benchmark-source-v1', sources: {} }), /three JS strings/)
})
