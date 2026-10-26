const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { explainFile } = require('./file-explainer')
const { inspectRecognition } = require('./recognition-engine')
const { layeredDescription } = require('./recognition-evidence')
const { PRESERVED_KINDS, fileActionPolicy } = require('./file-action-policy')
const { pe, zip } = require('../scripts/fixtures/signatures.cjs')

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64)])
const DUMP = Buffer.concat([Buffer.from('MDMP', 'latin1'), Buffer.alloc(64)])

async function scratch(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'zz-probe-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const write = async (relative, bytes) => {
    const target = path.join(root, relative)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, bytes)
    return target
  }
  return { root, write }
}

test('P0-1 database and component files never inherit a product-specific advice line', () => {
  for (const target of ['D:\\BaiduNetdisk\\resource.db', 'D:\\Data\\resource.db']) {
    const explanation = explainFile({ path: target })
    assert.equal(explanation.kind, 'database', target)
    assert.doesNotMatch(explanation.result, /网易云音乐/, target)
  }
  // The dedicated NetEase rule must keep working.
  const netease = explainFile({ path: 'D:\\Netease\\CloudMusic\\Library\\webdb.dat' })
  assert.match(netease.result, /网易云音乐/)
  // The generic fallback must not borrow a specialised same-kind role (for example Blender).
  assert.doesNotMatch(explainFile({ path: 'D:\\Data\\library.dll' }).result, /Blender/)
})

test('P0-2 recognitionTier survives and is recomputed once the header is known', async t => {
  const { write } = await scratch(t)
  const image = await inspectRecognition(await write(path.join('pics', 'shot.png'), PNG), { type: 'file' })
  assert.equal(image.explanation.recognitionTier, 'verified-format')
  const game = await inspectRecognition(await write(path.join('SaveGames', 'sample.sav'), Buffer.alloc(64, 7)), { type: 'file' })
  assert.equal(game.explanation.recognitionTier, 'local-context')
  for (const result of [image, game]) {
    assert.equal(typeof result.explanation.recognitionTier, 'string')
    assert.ok(Number.isFinite(result.explanation.recognitionConfidence))
  }
})

test('P0-3 a product name cannot override a verified executable; real dumps stay dumps', async t => {
  const { write } = await scratch(t)
  const program = await inspectRecognition(await write('Adobe Crash Processor.exe', pe(false)), { type: 'file' })
  assert.equal(program.explanation.kind, 'executable')
  assert.match(program.explanation.what, /可执行|PE/)
  const underRandomFolder = await inspectRecognition(await write(path.join('zz-probe-xmpv8q', 'Adobe Crash Processor.exe'), pe(false)), { type: 'file' })
  assert.equal(underRandomFolder.explanation.kind, 'executable')
  assert.match(underRandomFolder.explanation.what, /可执行|PE/)
  assert.doesNotMatch(underRandomFolder.explanation.what, /影音软件/)
  assert.equal(explainFile({ path: 'C:\\Dumps\\report.dmp' }).kind, 'crash-dump')
  assert.equal(explainFile({ path: 'C:\\CrashDumps\\session.log' }).kind, 'crash-dump')
})

test('P0-3 a verified PNG inside a save folder states both format and location role', async t => {
  const { write } = await scratch(t)
  const image = await inspectRecognition(await write(path.join('SaveGames', 'Thumb.png'), PNG), { type: 'file' })
  assert.match(image.explanation.what, /PNG/)
  assert.match(image.explanation.what, /存档/)
  // R2-3: the sharpened statement keeps the protected role, and the recognition layer no
  // longer sets `preserve` — protection comes from the role, not from an injected flag.
  assert.equal(image.explanation.kind, 'game-save')
  assert.ok(!image.explanation.preserve)
  assert.ok(PRESERVED_KINDS.has(image.explanation.kind))
})

test('R2c a trusted location role keeps its own advice instead of warning about the location', async t => {
  const { write } = await scratch(t)
  // KEEP role: `game-save` is protected by the deletion policy, so the role itself is what we
  // trust. The advice must therefore carry the role's own conclusion, not the "don't trust the
  // location" warning that would contradict the very decision we just made.
  const save = await write(path.join('SaveGames', 'Thumb.png'), PNG)
  const image = await inspectRecognition(save, { type: 'file' })
  assert.equal(image.explanation.kind, 'game-save')
  assert.equal(fileActionPolicy(
    { path: save, bytes: PNG.length, mtimeMs: Date.now(), explanationKind: image.explanation.kind },
    { apps: [], exclusions: [] }).actionLabel, '确认数据')
  assert.match(image.explanation.what, /PNG/)
  assert.match(image.explanation.what, /存档/)
  assert.match(image.explanation.result, /游戏进度/)
  assert.doesNotMatch(image.explanation.result, /不要仅凭文件名或所在位置/)
  assert.ok(!image.explanation.preserve)
  assert.ok(PRESERVED_KINDS.has(image.explanation.kind))

  // HEADER-WINS role: `crash-dump` is not protected, so the verified header genuinely overrides
  // the guessed location and the "don't trust the location" warning is still correct here.
  const dump = await write(path.join('CrashDumps', 'report.log'), PNG)
  const reTyped = await inspectRecognition(dump, { type: 'file' })
  assert.equal(reTyped.explanation.kind, 'media-file')
  assert.match(reTyped.explanation.result, /不要仅凭文件名或所在位置/)
})

test('P0-4 program resources are no longer described as looking temporary', async t => {
  const { write } = await scratch(t)
  const result = await inspectRecognition(await write('presentations.dll', pe()), { type: 'file' })
  assert.doesNotMatch(result.explanation.what, /看似临时/)
  assert.match(result.explanation.what, /程序组件|本地程序|PE/)
})

test('P0-5 unverified name/path conclusions never present as high confidence', async t => {
  const { write } = await scratch(t)
  const samples = [
    ['notes.log', Buffer.from('opaque binary payload \u0000\u0001\u0002', 'latin1')],
    ['readme.txt', Buffer.from('plain notes \u0000\u0001', 'latin1')]
  ]
  for (const [name, bytes] of samples) {
    const result = await inspectRecognition(await write(name, bytes), { type: 'file' })
    assert.equal(result.signature.status, 'unknown', name)
    assert.ok(result.explanation.confidence >= 0.9, `${name} keeps its own confidence`)
    assert.ok(result.explanation.recognitionConfidence <= 0.89, `${name} capped`)
    assert.ok(result.explanation.evidence.some(line => /有限文件头检查，但未确认格式/.test(line)), name)
  }
})

test('R2-2 cache roles keep their cache label when the cached bytes happen to be media', async t => {
  const { write } = await scratch(t)
  const cases = [
    [path.join('Cache', 'data.bin'), 'application-cache'],
    [path.join('Google', 'Chrome', 'User Data', 'Default', 'Cache', 'data.bin'), 'browser-cache'],
    [path.join('Google', 'Chrome', 'User Data', 'Default', 'Code Cache', 'js', 'data.bin'), 'browser-code-cache'],
    [path.join('Google', 'Chrome', 'User Data', 'Default', 'GPUCache', 'data.bin'), 'browser-gpu-cache'],
    [path.join('Microsoft', 'Windows', 'Explorer', 'thumbcache_32.db'), 'thumbnail-cache'],
    [path.join('shader-cache', 'x.bin'), 'shader-cache']
  ]
  for (const [relative, kind] of cases) {
    const result = await inspectRecognition(await write(relative, PNG), { type: 'file' })
    // The header really is a PNG here; the point is that a cache holding media is the expected
    // case, so the cache role and its wording must survive.
    assert.equal(result.signature.formatKind, 'media-file', relative)
    assert.equal(result.explanation.kind, kind, relative)
    assert.doesNotMatch(result.explanation.what, /PNG/, relative)
  }
})

test('R2-3 re-typing never injects preserve and never trades a protected role for a weaker kind', async t => {
  const { write } = await scratch(t)
  // Roles the deletion policy protects keep their kind, so the file stays in "需确认".
  for (const [relative, kind] of [
    [path.join('SaveGames', 'Thumb.png'), 'game-save'],
    [path.join('SaveGames', 'slot1.sav'), 'game-save'],
    [path.join('plugins', 'mod.bin'), 'software-plugin'],
    [path.join('mods', 'ext.bin'), 'software-plugin']
  ]) {
    const result = await inspectRecognition(await write(relative, PNG), { type: 'file' })
    assert.equal(result.signature.formatKind, 'media-file', relative)
    assert.equal(result.explanation.kind, kind, relative)
    assert.ok(PRESERVED_KINDS.has(result.explanation.kind), relative)
    assert.ok(!result.explanation.preserve, relative)
  }
  // Roles that carry no protection are still re-typed for a sharper statement, and still no
  // preserve flag is injected from the recognition layer.
  for (const relative of [path.join('Backup', 'old.bak'), path.join('logs', 'app.log')]) {
    const result = await inspectRecognition(await write(relative, PNG), { type: 'file' })
    assert.equal(result.signature.formatKind, 'media-file', relative)
    assert.equal(result.explanation.kind, 'media-file', relative)
    assert.ok(!result.explanation.preserve, relative)
  }
  // A verified header on an unestablished role is exercised directly (below), because a scratch
  // file under %TEMP% does not resolve to a plain `unknown` role. Here we only need to show the
  // statement is sharpened while the deletion stance is preserved.
  const nupkg = await inspectRecognition(await write('package.nupkg', zip('package.nuspec')), { type: 'file' })
  assert.equal(nupkg.signature.formatKind, 'installer')
  assert.ok(PRESERVED_KINDS.has(nupkg.explanation.kind), `nupkg kind ${nupkg.explanation.kind}`)
})

test('R2-3 the description layer never returns preserve and never weakens a protected role', () => {
  const guessRoles = ['crash-dump', 'trace-log', 'log-file', 'thumbnail-cache', 'shader-cache', 'browser-cache',
    'browser-code-cache', 'browser-gpu-cache', 'application-cache', 'backup-file', 'temporary-file',
    'temporary-directory-item', 'game-save', 'software-plugin']
  const provenFormats = ['executable', 'program-resource', 'database', 'design-project', 'ai-model', 'shortcut', 'media-file']
  const cacheRoles = new Set(['application-cache', 'browser-cache', 'browser-code-cache', 'browser-gpu-cache', 'thumbnail-cache', 'shader-cache'])
  const protectedFormats = new Set([...PRESERVED_KINDS])
  // The invariant that keeps deletion permission out of the recognition layer: no combination
  // of role and verified header may produce a `preserve` flag.
  for (const role of [...guessRoles, 'unknown', 'temporary-file']) {
    for (const formatKind of [...provenFormats, 'archive', 'document', 'installer', 'font-file', 'system-data']) {
      const description = layeredDescription({ kind: role, what: 'w', result: 'r' }, { status: 'verified', formatKind, formatLabel: 'label' })
      assert.ok(!description.preserve, `${role} + ${formatKind}`)
      assert.equal(typeof description.roleKind, 'string', `${role} + ${formatKind}`)
    }
  }
  // A protected role is never traded for a format kind the policy does not protect.
  for (const role of ['game-save', 'software-plugin']) {
    for (const formatKind of ['media-file', 'shortcut']) {
      const description = layeredDescription({ kind: role, what: 'w', result: 'r' }, { status: 'verified', formatKind, formatLabel: 'PNG 图片' })
      assert.equal(description.roleKind, role, `${role} + ${formatKind}`)
      assert.match(description.what, /PNG 图片/)
    }
  }
  // Cache roles keep both their kind and their wording when the cached bytes are media.
  for (const role of cacheRoles) {
    const description = layeredDescription({ kind: role, what: '缓存数据，用于减少重复加载。', result: 'r' }, { status: 'verified', formatKind: 'media-file', formatLabel: 'PNG 图片' })
    assert.equal(description.roleKind, role, role)
    assert.equal(description.what, '缓存数据，用于减少重复加载。', role)
  }
  // `unknown` adopts a format kind only when the policy protects it anyway.
  const unprotected = layeredDescription({ kind: 'unknown', what: 'w', result: 'r' }, { status: 'verified', formatKind: 'installer', formatLabel: 'NuGet 软件包' })
  assert.equal(unprotected.roleKind, 'unknown')
  const protectedFormat = layeredDescription({ kind: 'unknown', what: 'w', result: 'r' }, { status: 'verified', formatKind: 'system-data', formatLabel: 'Windows 注册表配置单元' })
  assert.equal(protectedFormat.roleKind, 'system-data')
  assert.ok(protectedFormats.has('system-data'))
})

test('R2-6 the CrashDumps path only implies a dump for non-program extensions', async t => {
  const { write } = await scratch(t)
  for (const [relative, bytes, kind] of [
    [path.join('CrashDumps', 'real.dmp'), DUMP, 'crash-dump'],
    [path.join('CrashDumps', 'app.exe.1234.dmp'), DUMP, 'crash-dump'],
    [path.join('CrashDumps', 'session.wer'), DUMP, 'crash-dump'],
    [path.join('CrashDumps', 'tool.exe'), pe(false), 'executable']
  ]) {
    const target = await write(relative, bytes)
    assert.equal(explainFile({ path: target }).kind, kind, `explainFile ${relative}`)
    assert.equal((await inspectRecognition(target, { type: 'file' })).explanation.kind, kind, `recognition ${relative}`)
  }
})
