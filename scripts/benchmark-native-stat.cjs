const fs = require('node:fs'), path = require('node:path'), Module = require('node:module'), assert = require('node:assert/strict')
const filename = path.resolve(__dirname, '../electron/native-index-scan.js'), source = fs.readFileSync(filename, 'utf8')
const start = source.indexOf('function nativeStat(message) {'), end = source.indexOf('function supportedHost()', start)
assert.ok(start >= 0 && end > start)
const replacement = `
const yes = () => true, no = () => false
function nativeStat(message) {
  if (!Array.isArray(message.stat) || message.stat.length !== 7 || !Number.isInteger(message.attributes) || message.attributes < 0 || message.attributes > 0xffffffff || (message.attributes & 0x541400)) throw Error('原生扫描返回的属性无效。')
  let values = message.stat
  if (typeof values[0] !== 'bigint' || typeof values[1] !== 'bigint' || typeof values[2] !== 'bigint' || typeof values[3] !== 'bigint' || typeof values[4] !== 'bigint' || typeof values[5] !== 'bigint' || typeof values[6] !== 'bigint') {
    values = values.map((value, index) => {
      if (typeof value !== 'bigint' && (typeof value !== 'string' || !/^-?\\d{1,20}$/.test(value))) throw Error('原生扫描返回的精确信息无效。')
      const number = BigInt(value)
      if (index < 4 && number < 0n) throw Error('原生扫描返回了负的大小或身份。')
      return number
    })
  }
  const [dev, ino, size, nlink, birth, mtime, ctime] = values
  if (dev < 0n || ino < 0n || size < 0n || nlink < 0n) throw Error('原生扫描返回了负的大小或身份。')
  if (dev > 0xffffffffn || ino > 0xffffffffffffffffn || size > 0x7fffffffffffffffn || nlink > 0xffffffffn ||
      birth < -0x8000000000000000n || birth > 0x7fffffffffffffffn || mtime < -0x8000000000000000n || mtime > 0x7fffffffffffffffn || ctime < -0x8000000000000000n || ctime > 0x7fffffffffffffffn) throw Error('原生扫描信息超出有效范围。')
  const directory = Boolean(message.attributes & 0x10)
  return { dev, ino, size, nlink, birthtimeNs: (birth - 116444736000000000n) * 100n, mtimeNs: (mtime - 116444736000000000n) * 100n, ctimeNs: (ctime - 116444736000000000n) * 100n,
    isDirectory: directory ? yes : no, isFile: directory ? no : yes, isSymbolicLink: no }
}
`
function load(content) { const m = new Module(filename, module); m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename)); m._compile(content, filename); return m.exports.nativeStat }
const engines = { original: load(source), candidate: load(source.slice(0, start) + replacement + source.slice(end)) }
function result(fn, value) {
  try { const s = fn(value); return { ...s, isDirectory: s.isDirectory(), isFile: s.isFile(), isSymbolicLink: s.isSymbolicLink() } }
  catch (error) { return { error: error.message } }
}
const samples = [
  { attributes: 32, stat: [1n, 18446744073709551615n, 3n, 1n, 0n, 116444736000000000n, 9223372036854775807n] },
  { attributes: 16, stat: ['4294967295', '3', '0', '2', '-9223372036854775808', '1', '2'] },
  ...[0, 1, 2, 3].map(i => ({ attributes: 32, stat: [0n, 1n, 2n, 3n, 4n, 5n, 6n].map((v, j) => i === j ? -1n : v) })),
  ...[0, 1, 2, 3, 4, 5, 6].map(i => ({ attributes: 32, stat: [0n, 1n, 2n, 3n, 4n, 5n, 6n].map((v, j) => i === j ? 'bad' : v) })),
  { attributes: 1024, stat: [] }, { attributes: 32, stat: [0n, 0n, 0n, 0n, -9223372036854775809n, 0n, 0n] }
]
for (const item of samples) assert.deepEqual(result(engines.original, item), result(engines.candidate, item))
const records = Array.from({ length: 2048 }, (_, i) => ({ attributes: i % 7 === 0 ? 16 : 32,
  stat: [1n, BigInt(i + 1), BigInt(i % 200), 1n, 133000000000000000n, 133000000000000100n, 133000000000000200n] }))
let expected, sink = 0n; const runs = []
for (const mode of ['original', 'candidate', 'candidate', 'original', 'original', 'candidate']) {
  const t = performance.now(); let total = 0n
  for (let i = 0; i < 1000000; i++) { const s = engines[mode](records[i % records.length]); total += s.size }
  const elapsedMs = Math.round(performance.now() - t); expected ??= total; assert.equal(total, expected); sink ^= total
  runs.push({ mode, elapsedMs })
}
console.log(JSON.stringify({ syntheticOnly: true, recordsPerRun: 1000000, invalidAndBoundarySamplesMatch: true, sink: String(sink), runs }))
