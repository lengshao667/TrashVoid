const test = require('node:test')
const assert = require('node:assert/strict')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const {
  loadCleanupRules,
  validateRule,
  expandRuleTargets,
  assertResolvedTargetSafe,
  buildCleanupRuleCandidates,
  ruleMatchesSample,
  findCandidateOverlaps,
  compareVersions,
  isWholeAreaTarget,
  evaluateRuleCompatibility
} = require('./cleanup-rule-engine')
const {
  matchesFilePattern,
  ruleAllowsFile,
  determineBaseRisk,
  collectCleanupEntries,
  loadRuleCandidatesFailClosed,
  buildUserFolderCandidate
} = require('./scanner')

test('Cleanup preparation starts independent checks together and keeps failures conservative', { skip: process.platform !== 'win32' }, async t => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'tv-rule-preparation-'))
  t.after(() => fsp.rm(root, { recursive: true, force: true }))
  const local = path.join(root, 'Local'), programs = path.join(root, 'Programs'), windows = path.join(root, 'Windows')
  const cache = path.join(local, 'Google', 'Chrome', 'User Data', 'Default', 'Cache')
  const executable = path.join(programs, 'Google', 'Chrome', 'Application', 'chrome.exe')
  await Promise.all([fsp.mkdir(cache, { recursive: true }), fsp.mkdir(path.dirname(executable), { recursive: true }),
    fsp.mkdir(path.join(windows, 'SoftwareDistribution', 'Download'), { recursive: true })])
  await fsp.writeFile(executable, 'fixture')
  const environment = { LOCALAPPDATA: local, ProgramFiles: programs, 'ProgramFiles(x86)': programs, WINDIR: windows,
    SystemRoot: windows, TRASHVOID_OS_RELEASE: '10.0.26200' }
  const Module = require('node:module'), { promisify } = require('node:util'), sourcePath = require.resolve('./cleanup-rule-engine')
  const source = await fsp.readFile(sourcePath, 'utf8')
  for (const fail of [false, true]) {
    const started = new Set(), allStarted = Promise.withResolvers(), release = Promise.withResolvers()
    function execFile() { throw Error('callback form is not used') }
    execFile[promisify.custom] = async (command, args) => {
      assert.equal(path.isAbsolute(command), true, 'system utilities must use absolute System32 paths')
      const base = path.basename(command).toLowerCase()
      const decoded = base === 'powershell.exe' ? Buffer.from(args.at(-1), 'base64').toString('utf16le') : ''
      const kind = base === 'tasklist.exe' ? 'process' : decoded.includes('VersionInfo.ProductVersion') ? 'version' : 'service'
      started.add(kind); if (started.size === 3) allStarted.resolve(true)
      await release.promise
      if (fail) throw Error('fixture unavailable')
      if (kind === 'process') return { stdout: '"chrome.exe","123","Console","1","1 K"\n' }
      if (kind === 'version') return { stdout: JSON.stringify([{ path: executable, version: '130.0.0.1' }]) }
      return { stdout: '[]' }
    }
    const instance = new Module(sourcePath, module), originalRequire = Module.createRequire(sourcePath)
    instance.filename = sourcePath; instance.paths = Module._nodeModulePaths(path.dirname(sourcePath))
    instance.require = id => id === 'node:child_process' ? { execFile } : originalRequire(id)
    instance._compile(source, sourcePath)
    const pending = instance.exports.buildCleanupRuleCandidates({ environment })
    let timer
    const simultaneous = await Promise.race([allStarted.promise, new Promise(resolve => { timer = setTimeout(() => resolve(false), 500) })])
    clearTimeout(timer); release.resolve()
    const result = await pending
    assert.equal(simultaneous, true, 'all three checks should start before any has finished')
    const browser = result.candidates.find(item => item.ruleId === 'chrome.web-cache')
    const update = result.candidates.find(item => item.ruleId === 'windows.update-download-cache')
    assert.ok(browser); assert.ok(update)
    assert.equal(browser.softwareRunning, true)
    assert.equal(browser.ruleCompatibilityStatus, fail ? 'unknown' : 'supported')
    assert.equal(browser.ruleRisk, fail ? 'caution' : 'safe')
    assert.equal(update.servicesRunning, fail)
  }
})

test('Slow rule target checks do not block the event loop', async () => {
  const Module = require('node:module'), sourcePath = require.resolve('./cleanup-rule-engine'), source = await fsp.readFile(sourcePath, 'utf8')
  const realFs = require('node:fs'), release = Promise.withResolvers()
  let syncCalls = 0, asyncCalls = 0, settled = false
  const instance = new Module(sourcePath, module), originalRequire = Module.createRequire(sourcePath)
  instance.filename = sourcePath; instance.paths = Module._nodeModulePaths(path.dirname(sourcePath))
  instance.require = id => id === 'node:fs' ? { ...realFs, existsSync: () => { syncCalls++; return true } }
    : id === 'node:fs/promises' ? { ...fsp, access: async () => { asyncCalls++; await release.promise } } : originalRequire(id)
  instance._compile(source, sourcePath)
  const rule = { id: 'fixture', target: { template: '%LOCALAPPDATA%\\Cache' } }
  const pending = instance.exports.expandRuleTargets(rule, { LOCALAPPDATA: os.tmpdir() }).then(value => { settled = true; return value })
  await new Promise(resolve => setImmediate(resolve))
  const stayedResponsive = asyncCalls === 1 && syncCalls === 0 && !settled
  release.resolve()
  const targets = await pending
  assert.equal(stayedResponsive, true)
  assert.deepEqual(targets, [path.join(os.tmpdir(), 'Cache')])
})

test('Cancelling a slow profile listing returns promptly and does not start path checks afterwards', async () => {
  const Module = require('node:module'), sourcePath = require.resolve('./cleanup-rule-engine'), source = await fsp.readFile(sourcePath, 'utf8')
  const release = Promise.withResolvers(), started = Promise.withResolvers(), controller = new AbortController()
  let accesses = 0
  const instance = new Module(sourcePath, module), originalRequire = Module.createRequire(sourcePath)
  instance.filename = sourcePath; instance.paths = Module._nodeModulePaths(path.dirname(sourcePath))
  instance.require = id => id === 'node:fs/promises' ? { ...fsp,
    readdir: async () => { started.resolve(); await release.promise; return [{ name: 'Default', isDirectory: () => true }] },
    access: async () => { accesses++ }
  } : originalRequire(id)
  instance._compile(source, sourcePath)
  const rule = { id: 'fixture', target: { template: '%LOCALAPPDATA%\\Profiles\\*\\Cache' } }
  const { waitForTask } = require('./unified-runtime')
  const pending = waitForTask(() => instance.exports.expandRuleTargets(rule, { LOCALAPPDATA: os.tmpdir() }, controller.signal), controller.signal)
  await started.promise
  controller.abort()
  await assert.rejects(pending, { code: 'ABORT_ERR' })
  assert.equal(accesses, 0)
  release.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(accesses, 0)
})

test('Cancellation is not reported as a cleanup-rule failure', async () => {
  const controller = new AbortController()
  const pending = loadRuleCandidatesFailClosed('C:', async ({ signal }) => {
    assert.equal(signal, controller.signal)
    controller.abort()
    throw Object.assign(Error('cancelled'), { code: 'ABORT_ERR' })
  }, controller.signal)
  await assert.rejects(pending, { code: 'ABORT_ERR' })
})

test('Version probes check shared paths once and fail closed when inaccessible', { skip: process.platform !== 'win32' }, async () => {
  const Module = require('node:module'), { promisify } = require('node:util'), sourcePath = require.resolve('./cleanup-rule-engine')
  const source = await fsp.readFile(sourcePath, 'utf8'), realFs = require('node:fs'), target = path.join(os.tmpdir(), 'fixture-app.exe')
  let syncCalls = 0, asyncCalls = 0, launches = 0, denied = false
  function execFile() { throw Error('callback form is not used') }
  execFile[promisify.custom] = async () => { launches++; return { stdout: JSON.stringify([{ path: target, version: '130.0.0.1' }]) } }
  const instance = new Module(sourcePath, module), originalRequire = Module.createRequire(sourcePath)
  instance.filename = sourcePath; instance.paths = Module._nodeModulePaths(path.dirname(sourcePath))
  instance.require = id => id === 'node:fs' ? { ...realFs, existsSync: () => { syncCalls++; return true } }
    : id === 'node:fs/promises' ? { ...fsp, access: async () => { asyncCalls++; if (denied) throw Object.assign(Error('denied'), { code: 'EACCES' }) } }
      : id === 'node:child_process' ? { execFile } : originalRequire(id)
  instance._compile(source, sourcePath)
  const rules = ['one', 'two'].map(id => ({ id, compatibility: { kind: 'file-version', paths: ['%LOCALAPPDATA%\\fixture-app.exe'] } }))
  const environment = { LOCALAPPDATA: os.tmpdir() }
  const found = await instance.exports.detectRuleVersions(rules, environment)
  assert.equal(syncCalls, 0); assert.equal(asyncCalls, 1); assert.equal(launches, 1)
  assert.equal(found.get('one'), '130.0.0.1'); assert.equal(found.get('two'), '130.0.0.1')
  denied = true
  const unavailable = await instance.exports.detectRuleVersions(rules, environment)
  assert.equal(unavailable.size, 0); assert.equal(launches, 1)
})

test('Concurrent profile checks preserve order and omit inaccessible targets', async () => {
  const Module = require('node:module'), sourcePath = require.resolve('./cleanup-rule-engine'), source = await fsp.readFile(sourcePath, 'utf8')
  const pendingChecks = [], instance = new Module(sourcePath, module), originalRequire = Module.createRequire(sourcePath)
  instance.filename = sourcePath; instance.paths = Module._nodeModulePaths(path.dirname(sourcePath))
  instance.require = id => id === 'node:fs/promises' ? { ...fsp,
    readdir: async () => ['Default', 'Profile 1', 'Profile 2'].map(name => ({ name, isDirectory: () => true })),
    access: target => new Promise((resolve, reject) => pendingChecks.push({ target, resolve, reject }))
  } : originalRequire(id)
  instance._compile(source, sourcePath)
  const rule = { id: 'fixture', target: { template: '%LOCALAPPDATA%\\Profiles\\*\\Cache' } }
  const result = instance.exports.expandRuleTargets(rule, { LOCALAPPDATA: os.tmpdir() })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pendingChecks.length, 3)
  pendingChecks[2].resolve(); pendingChecks[1].reject(Object.assign(Error('denied'), { code: 'EACCES' })); pendingChecks[0].resolve()
  assert.deepEqual(await result, [path.join(os.tmpdir(), 'Profiles', 'Default', 'Cache'), path.join(os.tmpdir(), 'Profiles', 'Profile 2', 'Cache')])
})

test('Built-in cleanup rules are verified, attributable and beginner-safe', () => {
  const rules = loadCleanupRules()
  assert.equal(rules.length, 167)
  for (const rule of rules) {
    assert.ok(Number.isInteger(rule.revision) && rule.revision > 0)
    assert.ok(['safe', 'caution'].includes(rule.risk))
    assert.ok(['delete-children', 'delete-matches', 'delete-file'].includes(rule.target.operation))
    assert.ok(rule.plainSummary.length > 20)
    assert.ok(rule.source.name)
    assert.match(rule.source.url, /^https:\/\//)
    assert.ok(rule.source.license)
    assert.ok(rule.tested.product)
    assert.ok(rule.tested.versionRange)
    assert.ok(rule.tested.method)
    assert.match(rule.tested.reviewedAt, /^\d{4}-\d{2}-\d{2}$/)
    if (rule.risk === 'safe') assert.ok(rule.compatibility)
    assert.ok(rule.samples.positive.every((sample) => ruleMatchesSample(rule, sample)))
    assert.ok(rule.samples.negative.every((sample) => !ruleMatchesSample(rule, sample)))
  }
  assert.equal(rules.find((rule) => rule.id === 'windows.update-download-cache').risk, 'caution')
  const werArchive = rules.find((rule) => rule.id === 'windows.wer-report-archive')
  assert.equal(werArchive.risk, 'caution')
  assert.equal(werArchive.minAgeHours, 720)
  assert.ok(werArchive.samples.negative.some((sample) => sample.includes('ReportQueue')))
  assert.equal(werArchive.target.operation, 'delete-matches')
  assert.equal(werArchive.requiresServicesStopped, true)
  assert.equal(werArchive.requiresSoftwareClosed, true)
  const cbs = rules.find(rule => rule.id === 'windows.cbs-history')
  assert.equal(cbs.risk, 'caution')
  assert.equal(cbs.minAgeHours, 168)
  assert.ok(cbs.requiresServicesStopped && cbs.requiresSoftwareClosed)
  const codexRules = rules.filter((rule) => rule.id.startsWith('codex.'))
  assert.equal(codexRules.length, 3)
  assert.ok(codexRules.every((rule) => rule.risk === 'caution' && rule.minAgeHours === 24))
  assert.ok(codexRules.every((rule) => rule.requiresSoftwareClosed && rule.processNames.includes('Codex.exe')))
  const firefoxAdditionalCaches = rules.filter((rule) => ['firefox.startup-cache', 'firefox.shader-cache'].includes(rule.id))
  assert.equal(firefoxAdditionalCaches.length, 2)
  assert.ok(firefoxAdditionalCaches.every((rule) => rule.risk === 'safe' && rule.processNames.includes('firefox.exe')))
  const graphicsDriverCaches = rules.filter((rule) => /^(nvidia|amd)\./.test(rule.id))
  assert.equal(graphicsDriverCaches.length, 8)
  assert.ok(graphicsDriverCaches.every((rule) => rule.risk === 'caution' && rule.minAgeHours === 168))
  const traeCaches = rules.filter((rule) => rule.id.startsWith('trae.'))
  assert.equal(traeCaches.length, 3)
  assert.ok(traeCaches.every((rule) => rule.risk === 'caution' && rule.minAgeHours === 24))
  assert.ok(traeCaches.every((rule) => rule.requiresSoftwareClosed && rule.processNames.includes('Trae.exe')))
  const operaCaches = rules.filter((rule) => rule.id.startsWith('opera.'))
  assert.equal(operaCaches.length, 4)
  assert.ok(operaCaches.every((rule) => rule.risk === 'safe' && rule.processNames.includes('opera.exe')))
  const wechatDevtoolsCaches = rules.filter((rule) => rule.id.startsWith('wechat-devtools.'))
  assert.equal(wechatDevtoolsCaches.length, 3)
  assert.ok(wechatDevtoolsCaches.every((rule) => rule.risk === 'caution' && rule.minAgeHours === 24))
  assert.ok(wechatDevtoolsCaches.every((rule) => (
    rule.requiresSoftwareClosed
    && rule.processNames.includes('微信开发者工具.exe')
    && rule.profilePattern === '^[a-f0-9]{32}$'
  )))
})

test('Graphics, TRAE and Opera rules resolve only exact cache directories', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-extra-caches-'))
  const localAppData = path.join(tempRoot, 'Local')
  const appData = path.join(tempRoot, 'Roaming')
  const expectedRoots = {
    'nvidia.compute-cache': path.join(appData, 'NVIDIA', 'ComputeCache'),
    'nvidia.dx-cache': path.join(localAppData, 'NVIDIA', 'DXCache'),
    'nvidia.gl-cache': path.join(localAppData, 'NVIDIA', 'GLCache'),
    'amd.dx-cache': path.join(localAppData, 'AMD', 'DxCache'),
    'amd.dx9-cache': path.join(localAppData, 'AMD', 'DX9Cache'),
    'amd.dxc-cache': path.join(localAppData, 'AMD', 'DxcCache'),
    'amd.vulkan-cache': path.join(localAppData, 'AMD', 'VkCache'),
    'amd.opengl-cache': path.join(localAppData, 'AMD', 'OglCache'),
    'trae.web-cache': path.join(appData, 'Trae', 'Cache'),
    'trae.code-cache': path.join(appData, 'Trae', 'Code Cache'),
    'trae.gpu-cache': path.join(appData, 'Trae', 'GPUCache'),
    'opera.code-cache': path.join(localAppData, 'Opera Software', 'Opera Stable', 'Code Cache'),
    'opera.gpu-cache': path.join(localAppData, 'Opera Software', 'Opera Stable', 'GPUCache')
  }
  await Promise.all(Object.values(expectedRoots).map((target) => fsp.mkdir(target, { recursive: true })))
  await fsp.mkdir(path.join(localAppData, 'AMD', 'RadeonSoftware'), { recursive: true })
  await fsp.mkdir(path.join(appData, 'Trae', 'User'), { recursive: true })
  await fsp.mkdir(path.join(appData, 'Trae', 'Local Storage'), { recursive: true })
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const build = await buildCleanupRuleCandidates({
    environment: {
      SystemDrive: path.parse(tempRoot).root.replace(/[\\/]$/, ''),
      WINDIR: path.join(tempRoot, 'Windows'),
      TEMP: path.join(localAppData, 'Temp'),
      LOCALAPPDATA: localAppData,
      APPDATA: appData,
      USERPROFILE: path.join(tempRoot, 'Profile'),
      ProgramData: path.join(tempRoot, 'ProgramData'),
      ProgramFiles: path.join(tempRoot, 'Program Files'),
      'ProgramFiles(x86)': path.join(tempRoot, 'Program Files (x86)')
    },
    detectedVersions: {
      'opera.web-cache': '120.0.0',
      'opera.media-cache': '120.0.0',
      'opera.code-cache': '120.0.0',
      'opera.gpu-cache': '120.0.0'
    }
  })
  const byRuleId = new Map(build.candidates.map((candidate) => [candidate.ruleId, candidate]))
  for (const [ruleId, expectedRoot] of Object.entries(expectedRoots)) {
    assert.equal(byRuleId.get(ruleId)?.root, expectedRoot)
  }
  assert.equal(byRuleId.get('opera.code-cache').ruleRisk, 'safe')
  assert.equal(byRuleId.get('opera.gpu-cache').ruleRisk, 'safe')
  assert.equal(byRuleId.get('nvidia.dx-cache').ruleRisk, 'caution')
  assert.equal(byRuleId.get('nvidia.dx-cache').ruleMinAgeHours, 0)
  assert.equal(byRuleId.get('trae.web-cache').ruleRisk, 'caution')
  assert.equal(byRuleId.get('trae.web-cache').ruleMinAgeHours, 24)
  const candidateRoots = new Set(build.candidates.map((candidate) => candidate.root.toLowerCase()))
  assert.ok(!candidateRoots.has(path.join(localAppData, 'AMD', 'RadeonSoftware').toLowerCase()))
  assert.ok(!candidateRoots.has(path.join(appData, 'Trae', 'User').toLowerCase()))
  assert.ok(!candidateRoots.has(path.join(appData, 'Trae', 'Local Storage').toLowerCase()))
})

test('Firefox startup and shader rules resolve only their exact profile cache directories', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-firefox-caches-'))
  const localAppData = path.join(tempRoot, 'Local')
  const appData = path.join(tempRoot, 'Roaming')
  const profileName = 'abc.default-release'
  const startupCache = path.join(localAppData, 'Mozilla', 'Firefox', 'Profiles', profileName, 'startupCache')
  const shaderCache = path.join(appData, 'Mozilla', 'Firefox', 'Profiles', profileName, 'shader-cache')
  await fsp.mkdir(startupCache, { recursive: true })
  await fsp.mkdir(shaderCache, { recursive: true })
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const build = await buildCleanupRuleCandidates({
    environment: {
      SystemDrive: path.parse(tempRoot).root.replace(/[\\/]$/, ''),
      WINDIR: path.join(tempRoot, 'Windows'),
      TEMP: path.join(localAppData, 'Temp'),
      LOCALAPPDATA: localAppData,
      APPDATA: appData,
      USERPROFILE: path.join(tempRoot, 'Profile'),
      ProgramFiles: path.join(tempRoot, 'Program Files'),
      'ProgramFiles(x86)': path.join(tempRoot, 'Program Files (x86)')
    },
    detectedVersions: {
      'firefox.startup-cache': '150.0.0',
      'firefox.shader-cache': '150.0.0'
    }
  })

  const startupCandidate = build.candidates.find((item) => item.ruleId === 'firefox.startup-cache')
  const shaderCandidate = build.candidates.find((item) => item.ruleId === 'firefox.shader-cache')
  assert.equal(startupCandidate.root, startupCache)
  assert.equal(shaderCandidate.root, shaderCache)
  assert.equal(startupCandidate.ruleRisk, 'safe')
  assert.equal(shaderCandidate.ruleRisk, 'safe')
})

test('The WER archive rule resolves only the archived machine-report directory', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-wer-archive-'))
  const programData = path.join(tempRoot, 'ProgramData')
  const archive = path.join(programData, 'Microsoft', 'Windows', 'WER', 'ReportArchive')
  await fsp.mkdir(archive, { recursive: true })
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const build = await buildCleanupRuleCandidates({
    environment: {
      SystemDrive: path.parse(tempRoot).root.replace(/[\\/]$/, ''),
      WINDIR: path.join(tempRoot, 'Windows'),
      TEMP: path.join(tempRoot, 'Temp'),
      LOCALAPPDATA: path.join(tempRoot, 'Local'),
      APPDATA: path.join(tempRoot, 'Roaming'),
      USERPROFILE: path.join(tempRoot, 'Profile'),
      ProgramData: programData
    },
    detectedVersions: { 'windows.wer-report-archive': '10.0.26200' }
  })
  const candidate = build.candidates.find((item) => item.ruleId === 'windows.wer-report-archive')

  assert.equal(candidate.root, archive)
  assert.equal(candidate.ruleRisk, 'caution')
  assert.equal(candidate.ruleMinAgeHours, 720)
  assert.equal(candidate.ruleCompatibilityStatus, 'supported')
})

test('Unsafe root rules and unverified rules are rejected', () => {
  const baseRule = {
    id: 'test.rule',
    revision: 1,
    label: 'Test',
    category: 'system-cache',
    risk: 'safe',
    compatibility: {
      kind: 'windows-release',
      minVersion: '10.0.19045',
      maxVersion: '10.0.26200'
    },
    target: { template: '%TEMP%', operation: 'delete-children' },
    what: 'Test',
    result: 'Test',
    plainSummary: 'This is a sufficiently descriptive test cleanup rule.',
    source: { name: 'Test', url: 'https://example.com/rule', license: 'Test' },
    tested: {
      platform: 'Windows 11',
      product: 'Test product',
      versionRange: '1.x',
      method: 'Fixture test',
      status: 'verified',
      reviewedAt: '2026-08-31'
    },
    samples: {
      positive: ['%TEMP%\\safe.tmp'],
      negative: ['%PROFILE%\\Documents\\keep.txt']
    }
  }
  assert.throws(() => validateRule({ ...baseRule, tested: { ...baseRule.tested, status: 'pending' } }), /Unverified/)
  assert.throws(() => validateRule({ ...baseRule, tested: { ...baseRule.tested, reviewedAt: '' } }), /review date/)
  assert.throws(() => validateRule({ ...baseRule, source: { ...baseRule.source, url: 'http://example.com' } }), /source URL/)
  assert.throws(() => validateRule({ ...baseRule, minAgeHours: 0 }), /minimum age/)
  assert.throws(() => validateRule({ ...baseRule, compatibility: undefined }), /compatibility probe/)
  assert.throws(() => validateRule({ ...baseRule, samples: { ...baseRule.samples, negative: ['%TEMP%\\must-not-match.tmp'] } }), /negative sample/)
  assert.throws(() => validateRule({
    ...baseRule,
    target: { template: '%PROFILE%\\Documents', operation: 'delete-children' }
  }), /sensitive data/)
  assert.throws(() => validateRule({
    ...baseRule,
    target: { template: '%LOCALAPPDATA%\\Microsoft\\Windows\\Explorer', operation: 'delete-matches', includePatterns: ['*.*'] }
  }), /unsafe file pattern/)
  assert.throws(() => assertResolvedTargetSafe(baseRule, 'C:\\Users\\u', {
    SystemDrive: 'C:',
    USERPROFILE: 'C:\\Users\\u'
  }), /protected root/)
})

test('Whole system and profile areas are refused before their samples are trusted', () => {
  for (const template of ['%PROFILE%', '%profile%\\', '%PROFILE%\\AppData', '%PROFILE%\\AppData\\Local', '%PROFILE%\\AppData\\Roaming', '%PROFILE%\\AppData\\LocalLow', '%SYSTEMDRIVE%\\Users', '%LOCALAPPDATA%\\', '%APPDATA%\\\\', '%WINDIR%\\', '%PROGRAMDATA%']) {
    assert.equal(isWholeAreaTarget(template), true, template)
  }
  for (const template of ['%LOCALAPPDATA%\\TEMP', '%WINDIR%\\Temp', '%APPDATA%\\Code\\Cache']) {
    assert.equal(isWholeAreaTarget(template), false, template)
  }
})

test('Sensitive user, account, project and messaging areas are rejected globally', () => {
  const baseRule = loadCleanupRules().find((rule) => rule.id === 'discord.web-cache')
  const targets = [
    '%PROFILE%\\Documents\\WeChat Files\\wxid\\FileStorage\\Cache',
    '%APPDATA%\\Example\\Local Storage\\Cache',
    '%APPDATA%\\Example\\Service Worker\\CacheStorage',
    '%APPDATA%\\Editor\\User\\workspaceStorage\\Cache',
    '%LOCALAPPDATA%\\Packages\\TencentWeChat\\LocalCache',
    '%APPDATA%\\Tencent\\xwechat\\radium\\Local Storage',
    '%APPDATA%\\Tencent\\QQ\\Cookies'
  ]

  for (const [index, template] of targets.entries()) {
    assert.throws(() => validateRule({
      ...baseRule,
      id: `test.sensitive-${index}`,
      target: { template, operation: 'delete-children' }
    }), /(sensitive data|protected application data area)/)
  }

  for (const template of ['%PROFILE%', '%LOCALAPPDATA%', '%WINDIR%', '%PROGRAMDATA%', '%APPDATA%\Local']) {
    assert.throws(() => validateRule({
      ...baseRule,
      id: `test.whole-area-${template.replace(/[^a-z]+/gi, '-').toLowerCase()}`,
      target: { template, operation: 'delete-children' }
    }), /(whole system or profile area|not narrowly scoped)/)
  }

  assert.throws(() => validateRule({
    ...baseRule,
    id: 'test.broad-wildcard',
    target: { template: '%APPDATA%\\Tencent\\*\\Cache', operation: 'delete-children' },
    profilePattern: '^[^\\\\/]+$'
  }), /wildcard scope/)
})

test('WeChat and QQ dedicated caches are caution-only and require closed apps', () => {
  const rules = loadCleanupRules()
  for (const id of ['wechat.desktop-web-cache', 'qq.desktop-web-cache']) {
    const rule = rules.find((item) => item.id === id)
    assert.equal(rule.risk, 'caution')
    assert.equal(rule.minAgeHours, 24)
    assert.equal(rule.requiresSoftwareClosed, true)
    assert.ok(rule.processNames.length > 0)
    assert.equal(rule.target.operation, 'delete-children')
  }
})

test('Resolved targets cannot enter personal folders even if validation is bypassed', () => {
  const rule = { id: 'test.runtime-guard' }
  assert.throws(() => assertResolvedTargetSafe(
    rule,
    'C:\\Users\\u\\Documents\\WeChat Files\\wxid\\FileStorage',
    {
      SystemDrive: 'C:',
      USERPROFILE: 'C:\\Users\\u',
      LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
      APPDATA: 'C:\\Users\\u\\AppData\\Roaming'
    }
  ), /sensitive data/)
})

test('WeChat Developer Tools rules resolve only 32-character account cache directories', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-wechat-devtools-'))
  const localAppData = path.join(tempRoot, 'Local')
  const accountId = '54252acabaf469132762ee64310ac078'
  const accountRoot = path.join(localAppData, '微信开发者工具', 'User Data', accountId)
  const expectedRoots = [
    path.join(accountRoot, 'Default', 'Cache'),
    path.join(accountRoot, 'Default', 'Code Cache'),
    path.join(accountRoot, 'Default', 'GPUCache')
  ]
  await Promise.all(expectedRoots.map((target) => fsp.mkdir(target, { recursive: true })))
  await fsp.mkdir(path.join(localAppData, '微信开发者工具', 'User Data', 'not-an-account', 'Default', 'Cache'), { recursive: true })
  await fsp.mkdir(path.join(accountRoot, 'Default', 'Local Storage'), { recursive: true })
  await fsp.mkdir(path.join(accountRoot, 'WeappPlugin'), { recursive: true })
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const build = await buildCleanupRuleCandidates({
    environment: {
      SystemDrive: path.parse(tempRoot).root.replace(/[\\/]$/, ''),
      WINDIR: path.join(tempRoot, 'Windows'),
      TEMP: path.join(localAppData, 'Temp'),
      LOCALAPPDATA: localAppData,
      APPDATA: path.join(tempRoot, 'Roaming'),
      USERPROFILE: path.join(tempRoot, 'Profile'),
      ProgramFiles: path.join(tempRoot, 'Program Files'),
      'ProgramFiles(x86)': path.join(tempRoot, 'Program Files (x86)')
    }
  })
  const candidates = build.candidates.filter((item) => item.ruleId.startsWith('wechat-devtools.'))
  assert.deepEqual(candidates.map((item) => item.root).sort(), expectedRoots.sort())
  assert.ok(candidates.every((item) => item.ruleRisk === 'caution' && item.ruleMinAgeHours === 24))
  assert.ok(candidates.every((item) => item.processNames.includes('微信开发者工具.exe')))
  const roots = new Set(candidates.map((item) => item.root.toLowerCase()))
  assert.ok(!roots.has(path.join(accountRoot, 'Default', 'Local Storage').toLowerCase()))
  assert.ok(!roots.has(path.join(accountRoot, 'WeappPlugin').toLowerCase()))
})

test('Rules that require software to close must declare executable process names', () => {
  const rule = loadCleanupRules().find((candidate) => candidate.id === 'chrome.web-cache')
  assert.throws(() => validateRule({ ...rule, processNames: [] }), /valid process names/)
  assert.throws(() => validateRule({ ...rule, processNames: ['C:\\Chrome\\chrome.exe'] }), /valid process names/)
})

test('Rules that depend on idle Windows services must declare valid service names', () => {
  const rule = loadCleanupRules().find((candidate) => candidate.id === 'windows.update-download-cache')
  assert.throws(() => validateRule({ ...rule, serviceNames: [] }), /valid service names/)
  assert.throws(() => validateRule({ ...rule, serviceNames: ['wuauserv & unsafe'] }), /valid service names/)
})

test('Version compatibility is deterministic and safe rules downgrade outside the verified range', () => {
  const rule = loadCleanupRules().find((candidate) => candidate.id === 'edge.web-cache')
  assert.equal(compareVersions('152.0.1', '152.0.0'), 1)
  assert.equal(compareVersions('1.127', '1.127.0'), 0)
  assert.equal(evaluateRuleCompatibility(rule, '152.0.4191.53').status, 'supported')
  assert.equal(evaluateRuleCompatibility(rule, '300.0.0').status, 'out-of-range')
  assert.equal(evaluateRuleCompatibility(rule, undefined).status, 'unknown')
})

test('An out-of-range browser version produces a caution candidate', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-version-range-'))
  const localAppData = path.join(tempRoot, 'Local')
  const edgeCache = path.join(localAppData, 'Microsoft', 'Edge', 'User Data', 'Default', 'Cache')
  await fsp.mkdir(edgeCache, { recursive: true })
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const build = await buildCleanupRuleCandidates({
    environment: {
      SystemDrive: path.parse(tempRoot).root.replace(/[\\/]$/, ''),
      WINDIR: path.join(tempRoot, 'Windows'),
      TEMP: path.join(localAppData, 'Temp'),
      LOCALAPPDATA: localAppData,
      APPDATA: path.join(tempRoot, 'Roaming'),
      USERPROFILE: path.join(tempRoot, 'Profile'),
      ProgramFiles: path.join(tempRoot, 'Program Files'),
      'ProgramFiles(x86)': path.join(tempRoot, 'Program Files (x86)')
    },
    detectedVersions: { 'edge.web-cache': '300.0.0' }
  })
  const candidate = build.candidates.find((item) => item.ruleId === 'edge.web-cache')

  assert.equal(candidate.ruleDeclaredRisk, 'safe')
  assert.equal(candidate.ruleRisk, 'caution')
  assert.equal(candidate.safeCleanup, false)
  assert.equal(candidate.ruleCompatibilityStatus, 'out-of-range')
  assert.match(candidate.plainSummary, /超出已验证范围/)
})

test('A reviewed rule keeps its declared caution risk inside a protected system directory', () => {
  const risks = {
    protectedRoots: ['C:\\Windows'],
    safeRoots: ['C:\\Windows\\SoftwareDistribution\\Download']
  }
  const measurement = {
    cleanupCandidate: true,
    safeCleanup: false,
    ruleRisk: 'caution'
  }
  assert.equal(
    determineBaseRisk(measurement, 'C:\\Windows\\SoftwareDistribution\\Download\\update.cab', risks),
    'caution'
  )
})

test('Matched rules include only their declared filenames', () => {
  const measurement = {
    cleanupOperation: 'delete-matches',
    includePatterns: ['thumbcache_*.db'],
    excludePatterns: []
  }
  assert.equal(matchesFilePattern('thumbcache_2560.db', 'thumbcache_*.db'), true)
  assert.equal(ruleAllowsFile(measurement, 'thumbcache_2560.db'), true)
  assert.equal(ruleAllowsFile(measurement, 'iconcache_2560.db'), false)
  assert.equal(ruleAllowsFile(measurement, 'personal-photo.jpg'), false)
})

test('Wildcard expansion stays within one matching profile directory', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-rules-'))
  const cachePath = path.join(tempRoot, 'Profiles', 'Default', 'Cache')
  const ignoredPath = path.join(tempRoot, 'Profiles', 'Guest', 'Cache')
  await fsp.mkdir(cachePath, { recursive: true })
  await fsp.mkdir(ignoredPath, { recursive: true })
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const rule = {
    id: 'test.profile-cache',
    target: { template: '%LOCALAPPDATA%\\Profiles\\*\\Cache' },
    profilePattern: '^Default$'
  }
  const targets = await expandRuleTargets(rule, { LOCALAPPDATA: tempRoot })
  assert.deepEqual(targets, [cachePath])
})

test('Runtime rule audit reports duplicate targets and nested overlaps', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-rule-audit-'))
  const localAppData = path.join(tempRoot, 'Local')
  const sharedTemp = path.join(localAppData, 'Temp')
  await fsp.mkdir(sharedTemp, { recursive: true })
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const build = await buildCleanupRuleCandidates({
    environment: {
      SystemDrive: path.parse(tempRoot).root.replace(/[\\/]$/, ''),
      WINDIR: path.join(tempRoot, 'Windows'),
      TEMP: sharedTemp,
      LOCALAPPDATA: localAppData,
      APPDATA: path.join(tempRoot, 'Roaming'),
      USERPROFILE: path.join(tempRoot, 'Profile')
    }
  })

  assert.equal(build.audit.duplicateTargetCount, 1)
  assert.deepEqual(build.audit.duplicateTargets.map((item) => item.skippedRuleId), ['windows.local-temp'])

  const overlaps = findCandidateOverlaps([
    { ruleId: 'parent', root: path.join(tempRoot, 'Cache') },
    { ruleId: 'child', root: path.join(tempRoot, 'Cache', 'GPUCache') },
    { ruleId: 'sibling', root: path.join(tempRoot, 'Other') }
  ])
  assert.equal(overlaps.length, 1)
  assert.equal(overlaps[0].leftRuleId, 'parent')
  assert.equal(overlaps[0].rightRuleId, 'child')
})

test('Rule loading fails closed without restoring unverified cleanup candidates', async () => {
  const result = await loadRuleCandidatesFailClosed('C:', async () => {
    throw new Error('broken rule document')
  })

  assert.deepEqual(result.candidates, [])
  assert.equal(result.audit, null)
  assert.match(result.error, /broken rule document/)
})

test('Personal folders, including Downloads, are advisory-only and never cleanup candidates', () => {
  const home = 'C:\\Users\\u'
  const downloads = buildUserFolderCandidate(home, 'Downloads')
  const documents = buildUserFolderCandidate(home, 'Documents')

  assert.equal(downloads.cleanupCandidate, false)
  assert.match(downloads.plainSummary, /不会自动勾选或清理/)
  assert.equal(documents.cleanupCandidate, false)
})

test('Cleanup collection scans past the former 500-file limit', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-rule-limit-'))
  await Promise.all(Array.from({ length: 501 }, (_, index) => (
    fsp.writeFile(path.join(tempRoot, `cache-${String(index).padStart(3, '0')}.tmp`), 'cache')
  )))
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const collection = await collectCleanupEntries([
    {
      id: 'rule-test-limit',
      name: '测试缓存规则',
      root: tempRoot,
      type: 'cache',
      cleanupCandidate: true,
      safeCleanup: true,
      risk: 'safe',
      ruleRisk: 'safe',
      ruleId: 'test.limit',
      ruleLabel: '测试缓存规则',
      cleanupOperation: 'delete-children'
    }
  ], { protectedRoots: [], safeRoots: [tempRoot] })

  assert.equal(collection.entries.length, 501)
  assert.deepEqual(collection.truncations, [])
  assert.equal(collection.statistics[0].matchedFiles, 501)
  assert.ok(collection.entries.every((item) => item.scanPartial !== true))
})

test('Cleanup collection does not claim truncation when exactly 500 files were fully scanned', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-rule-exact-limit-'))
  await Promise.all(Array.from({ length: 500 }, (_, index) => (
    fsp.writeFile(path.join(tempRoot, `cache-${String(index).padStart(3, '0')}.tmp`), 'cache')
  )))
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const collection = await collectCleanupEntries([
    {
      id: 'rule-test-exact-limit',
      name: '精确上限测试',
      root: tempRoot,
      type: 'cache',
      cleanupCandidate: true,
      safeCleanup: true,
      risk: 'safe',
      ruleId: 'test.exact-limit',
      ruleLabel: '精确上限测试',
      cleanupOperation: 'delete-children'
    }
  ], { protectedRoots: [], safeRoots: [tempRoot] })

  assert.equal(collection.entries.length, 500)
  assert.deepEqual(collection.truncations, [])
  assert.ok(collection.entries.every((item) => item.scanPartial !== true))
})

test('Cleanup collection keeps files newer than the rule retention period out of the list', async (t) => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-rule-age-'))
  const oldFile = path.join(tempRoot, 'old.tmp')
  const newFile = path.join(tempRoot, 'new.tmp')
  await fsp.writeFile(oldFile, 'old')
  await fsp.writeFile(newFile, 'new')
  const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000)
  await fsp.utimes(oldFile, oldTime, oldTime)
  t.after(() => fsp.rm(tempRoot, { recursive: true, force: true }))

  const collection = await collectCleanupEntries([{
    id: 'rule-test-age',
    name: '保留期测试',
    root: tempRoot,
    type: 'cache',
    cleanupCandidate: true,
    safeCleanup: true,
    risk: 'safe',
    ruleId: 'test.age',
    ruleLabel: '保留期测试',
    ruleMinAgeHours: 24,
    cleanupOperation: 'delete-children'
  }], { protectedRoots: [], safeRoots: [tempRoot] })

  assert.deepEqual(collection.entries.map((item) => item.name), ['old.tmp'])
  assert.equal(collection.entries[0].ruleMinAgeHours, 24)
})
