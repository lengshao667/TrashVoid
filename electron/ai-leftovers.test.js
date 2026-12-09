const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path').win32
const { normalize } = require('./uninstall-residue-policy')
const { multiDriveStandardRoots } = require('./historical-leftovers')
const {
  scanUnknownLeftoverCandidates,
  buildLeftoverDiscoveryPrompt,
  parseAiLeftoverReply
} = require('./ai-leftovers')

function createMockFs() {
  const now = Date.UTC(2026, 11, 7)
  const nodes = new Map()
  const add = (target, kind = 'directory', bytes = 0, ageDays = 30) => {
    const parent = path.dirname(target)
    if (parent !== target && !nodes.has(normalize(parent))) add(parent, 'directory', 0, ageDays)
    const mtimeMs = now - ageDays * 24 * 60 * 60 * 1000
    nodes.set(normalize(target), {
      target, kind, size: bytes, dev: 1, ino: nodes.size + 1,
      mtimeMs, ctimeMs: mtimeMs, birthtimeMs: mtimeMs, nlink: 1
    })
  }
  const missing = () => Object.assign(Error('missing'), { code: 'ENOENT' })
  const filesystem = {
    lstat: async target => {
      const value = nodes.get(normalize(target))
      if (!value) throw missing()
      return {
        ...value,
        isDirectory: () => value.kind === 'directory',
        isFile: () => value.kind === 'file',
        isSymbolicLink: () => value.kind === 'link'
      }
    },
    readdir: async target => [...nodes.values()]
      .filter(n => normalize(n.target) !== normalize(target) && normalize(path.dirname(n.target)) === normalize(target))
      .map(n => ({
        name: path.basename(n.target),
        isFile: () => n.kind === 'file',
        isDirectory: () => n.kind === 'directory',
        isSymbolicLink: () => n.kind === 'link'
      }))
  }
  return { now, add, filesystem }
}

test('multiDriveStandardRoots expands primary scope and adds secondary fixed-drive standard app dirs only', () => {
  const roots = multiDriveStandardRoots(['C:\\'], ['C:\\', 'D:\\', 'E:\\'], {
    USERPROFILE: 'C:\\Users\\Alice'
  })
  const lowerRoots = roots.map(r => r.toLowerCase())
  assert.ok(lowerRoots.some(r => /\\appdata\\roaming$/i.test(r)))
  assert.ok(lowerRoots.some(r => /\\appdata\\local$/i.test(r)))
  assert.ok(lowerRoots.some(r => /\\appdata\\locallow$/i.test(r)))
  assert.ok(lowerRoots.includes('c:\\programdata'))
  assert.ok(lowerRoots.includes('c:\\program files'))
  assert.ok(lowerRoots.includes('d:\\program files'))
  assert.ok(lowerRoots.includes('d:\\program files (x86)'))
  assert.ok(lowerRoots.includes('e:\\programdata'))
  assert.equal(lowerRoots.includes('d:\\'), false, 'never crawl arbitrary D:\\ root recursively')
})

test('scanUnknownLeftoverCandidates filters live/recent/known folders, protects privacy in prompt, and parses AI results safely', async () => {
  const { now, add, filesystem } = createMockFs()
  const env = {
    APPDATA: 'C:\\Users\\SecretUser\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\SecretUser\\AppData\\Local',
    USERPROFILE: 'C:\\Users\\SecretUser',
    PROGRAMDATA: 'C:\\ProgramData',
    SYSTEMDRIVE: 'C:'
  }

  // 1. Unknown aged app folder with cache subdir
  add('C:\\Users\\SecretUser\\AppData\\Local\\OldFlashCenter\\Cache\\data_0', 'file', 12 * 1024 * 1024, 45)
  add('C:\\Users\\SecretUser\\AppData\\Local\\OldFlashCenter\\logs\\run.log', 'file', 1024, 45)

  // 2. Unknown secondary-drive Program Files data leftover without active binaries
  add('D:\\Program Files\\LegacyScreenRec\\logs\\rec.log', 'file', 8 * 1024 * 1024, 60)

  // 3. Installed app on disk -> MUST skip
  add('C:\\Users\\SecretUser\\AppData\\Roaming\\ActiveTool\\cache.dat', 'file', 20 * 1024 * 1024, 40)

  // 4. Recently modified (2 days ago) in AppData -> MUST skip
  add('C:\\Users\\SecretUser\\AppData\\Local\\FreshUnknown\\cache.bin', 'file', 15 * 1024 * 1024, 2)

  // 5. Known built-in catalogue folder -> handled by 检查旧目录, MUST skip here
  add('C:\\Users\\SecretUser\\AppData\\Roaming\\Tencent\\WeChat\\data.bin', 'file', 30 * 1024 * 1024, 50)

  // 6. Unregistered live portable tool in Program Files holding .exe -> MUST skip
  add('D:\\Program Files\\PortableViewer\\viewer.exe', 'file', 20 * 1024 * 1024, 50)

  const scanned = await scanUnknownLeftoverCandidates({
    registered: [{ name: 'ActiveTool', location: 'C:\\Program Files\\ActiveTool' }],
    environment: env,
    filesystem,
    drives: ['C:\\', 'D:\\'],
    storageProbe: async () => ({ allowed: true }),
    now: () => now,
    minBytes: 5 * 1024 * 1024
  })

  assert.deepEqual(
    scanned.candidates.map(c => c.name).sort(),
    ['LegacyScreenRec', 'OldFlashCenter']
  )

  const prompt = buildLeftoverDiscoveryPrompt(scanned.candidates)
  assert.ok(!prompt.includes('SecretUser'), 'account username must never appear in AI prompt')
  assert.ok(!prompt.includes('C:\\Users\\'), 'raw Windows drive paths must never appear in AI prompt')
  assert.ok(prompt.includes('OldFlashCenter'))
  assert.ok(prompt.includes('LegacyScreenRec'))

  const fakeReply = JSON.stringify([
    {
      id: scanned.candidates.find(c => c.name === 'OldFlashCenter').id,
      owner: 'Flash 中心',
      category: '客户端残留',
      riskLevel: 'low',
      likelyUninstalled: true,
      what: 'Flash 中心客户端残留的网页缓存与历史日志目录。',
      reason: '超过 45 天未改动，如已卸载 Flash 中心可放心移入回收站。'
    },
    { id: 'u999', owner: 'Hallucinated App', riskLevel: 'low', what: 'x', reason: 'y' }
  ])

  const parsed = parseAiLeftoverReply(fakeReply, scanned.candidates)
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].owner, 'Flash 中心')
  assert.equal(parsed[0].aiDiscovered, true)
  assert.equal(parsed[0].selectable, false, 'AI-identified leftovers stay strictly read-only until user reviews')
  assert.equal(parsed[0].path.toLowerCase(), 'c:\\users\\secretuser\\appdata\\local\\oldflashcenter')
})

test('scanUnknownLeftoverCandidates works with real fs even when scoped unifiedRuntime is configured without an active task', async t => {
  const fsp = require('node:fs/promises')
  const os = require('node:os')
  const { createScopedRuntime } = require('./scoped-runtime')
  const { configureUnifiedRuntime } = require('./unified-runtime')
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'tv-ai-leftover-runtime-'))
  t.after(async () => {
    configureUnifiedRuntime(null)
    await fsp.rm(root, { recursive: true, force: true })
  })
  const appData = path.join(root, 'AppData', 'Roaming')
  const staleDir = path.join(appData, 'StaleTool')
  await fsp.mkdir(staleDir, { recursive: true })
  const staleFile = path.join(staleDir, 'cache.dat')
  await fsp.writeFile(staleFile, Buffer.alloc(64 * 1024, 1))
  const oldTime = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
  await fsp.utimes(staleFile, oldTime, oldTime)
  await fsp.utimes(staleDir, oldTime, oldTime)

  const runtime = createScopedRuntime({ directory: path.join(root, 'records') })
  configureUnifiedRuntime(runtime)

  const scanned = await scanUnknownLeftoverCandidates({
    registered: [],
    roots: [appData],
    storageProbe: async () => ({ allowed: true }),
    minBytes: 1024
  })
  assert.equal(scanned.candidates.length, 1)
  assert.equal(scanned.candidates[0].name, 'StaleTool')
})

test('scanUnknownLeftoverCandidates includes sanitized sampleFiles, nested subfolders and custom extensions without leaking secrets', async () => {
  const { now, add, filesystem } = createMockFs()
  const env = {
    APPDATA: 'C:\\Users\\SecretUser\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\SecretUser\\AppData\\Local',
    USERPROFILE: 'C:\\Users\\SecretUser',
    PROGRAMDATA: 'C:\\ProgramData',
    SYSTEMDRIVE: 'C:'
  }
  add('C:\\Users\\SecretUser\\AppData\\Local\\miniworddata121\\data\\maps\\MiniWorld_config.ini', 'file', 8 * 1024 * 1024, 40)
  add('C:\\Users\\SecretUser\\AppData\\Local\\miniworddata121\\data\\maps\\SecretUser_1234567890.uasset', 'file', 2 * 1024 * 1024, 40)
  const scanned = await scanUnknownLeftoverCandidates({
    registered: [],
    environment: env,
    filesystem,
    drives: ['C:\\'],
    storageProbe: async () => ({ allowed: true }),
    now: () => now,
    minBytes: 5 * 1024 * 1024
  })
  assert.equal(scanned.candidates.length, 1)
  const cand = scanned.candidates[0]
  assert.ok(cand.sampleFiles.includes('MiniWorld_config.ini'))
  assert.ok(cand.sampleFiles.some(name => name.includes('<用户>') && name.includes('<id>') && name.endsWith('.uasset')))
  assert.ok(cand.subfolders.includes('data\\maps'))
  assert.ok(cand.topExtensions.includes('.uasset'))
  const prompt = buildLeftoverDiscoveryPrompt(scanned.candidates)
  assert.ok(!prompt.includes('SecretUser'))
  assert.ok(!prompt.includes('1234567890'))
  assert.ok(prompt.includes('MiniWorld_config.ini'))
})

test('scanUnknownLeftoverCandidates extracts safe productClues from shallow config files without leaking secrets', async () => {
  const { now, add, filesystem } = createMockFs()
  const env = {
    APPDATA: 'C:\\Users\\SecretUser\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\SecretUser\\AppData\\Local',
    USERPROFILE: 'C:\\Users\\SecretUser',
    PROGRAMDATA: 'C:\\ProgramData',
    SYSTEMDRIVE: 'C:'
  }
  const iniPath = 'C:\\Users\\SecretUser\\AppData\\Local\\xyz99\\config.ini'
  add(iniPath, 'file', 512, 40)
  add('C:\\Users\\SecretUser\\AppData\\Local\\xyz99\\pack.dat', 'file', 8 * 1024 * 1024, 40)
  const fsWithRead = {
    ...filesystem,
    readFile: async target => normalize(target) === normalize(iniPath)
      ? '[App]\nProductName=Demo Studio Pro\nPublisher=Acme Corp\nAuthor=SecretUser\n'
      : ''
  }
  const scanned = await scanUnknownLeftoverCandidates({
    registered: [],
    environment: env,
    filesystem: fsWithRead,
    drives: ['C:\\'],
    storageProbe: async () => ({ allowed: true }),
    now: () => now,
    minBytes: 5 * 1024 * 1024
  })
  assert.equal(scanned.candidates.length, 1)
  assert.deepEqual(scanned.candidates[0].productClues, ['Demo Studio Pro', 'Acme Corp'])
  const prompt = buildLeftoverDiscoveryPrompt(scanned.candidates)
  assert.ok(prompt.includes('Demo Studio Pro'))
  assert.ok(prompt.includes('Acme Corp'))
  assert.ok(!prompt.includes('SecretUser'))
})
