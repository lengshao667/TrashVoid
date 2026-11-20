const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const syncFs = require('node:fs')
const path = require('node:path')
const { Worker } = require('node:worker_threads')
const { createHash, randomUUID } = require('node:crypto')
const { sourceTree, runtimeFiles, verifyBaseline } = require('./benchmark-first-index.cjs')
const harnessHashes = async () => Object.fromEntries(await Promise.all(['benchmark-full-index.cjs', 'benchmark-first-index.cjs'].map(async file => [file, createHash('sha256').update(await fs.readFile(path.join(__dirname, file))).digest('hex')])))

async function main() {
  const drive = process.argv[2] || 'C:', outputParent = path.resolve(process.argv[3] || 'D:\\Download'), smoke = process.argv.includes('--smoke')
  const sourceOption = process.argv.indexOf('--source-root'), project = sourceOption >= 0 ? path.resolve(process.argv[sourceOption + 1]) : path.resolve(__dirname, '..')
  let sourceManifest
  if (sourceOption >= 0) {
    sourceManifest = JSON.parse(await fs.readFile(path.join(path.dirname(project), 'source.json'), 'utf8'))
    assert.equal(sourceManifest.snapshotDirectory, project); await verifyBaseline(sourceManifest)
  }
  const { refreshStorageRoots } = require(path.join(project, 'electron/cloud-storage'))
  const { indexReader, key } = require(path.join(project, 'electron/unified-index-store'))
  if (!/^[a-z]:$/i.test(drive)) throw Error('Specify one local drive, such as C:')
  const requestedRoot = drive.toUpperCase() + '\\', parentStat = await fs.lstat(outputParent)
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || key(await fs.realpath(outputParent)) !== key(outputParent)) throw Error('Output parent must be a real local directory')
  if (!smoke && key(path.parse(outputParent).root) === key(requestedRoot)) throw Error('Store measurement output on another drive')
  const base = await fs.mkdtemp(path.join(outputParent, 'trashvoid-full-index-')), filename = path.join(base, 'snapshot-' + randomUUID() + '.sqlite')
  const root = smoke ? path.join(base, 'data') : requestedRoot
  await fs.writeFile(path.join(base, 'owner.json'), JSON.stringify({ kind: 'TV-readonly-scan-benchmark-v1', root, filename: path.basename(filename), smoke }), { flag: 'wx' })
  if (smoke) {
    for (let i = 0; i < 65; i++) { const folder = path.join(root, 'folder-' + i % 5); await fs.mkdir(folder, { recursive: true }); await fs.writeFile(path.join(folder, i + '.txt'), 'smoke fixture') }
  }
  const before = await sourceTree(project), runtimeBefore = await runtimeFiles(sourceManifest?.project || project), harnessBefore = await harnessHashes()
  const preparationStarted = performance.now(), storageRoots = await refreshStorageRoots({ force: true })
  const cancellation = new SharedArrayBuffer(4), appData = path.join(process.env.APPDATA, 'trashvoid-app')
  const excludedRoots = ['scan-records', 'scoped-records', 'reader-profiles'].map(name => path.join(appData, name))
  excludedRoots.push(path.resolve(__dirname, '../.trashvoid-private'))
  let active, stopRequested = false, stopAt = 0, phase = 'first-index', latest = {}, started = performance.now()
  const preparationMs = Math.round(started - preparationStarted)
  let publication = Promise.resolve()
  function publish(extra = {}) {
    const status = { phase, elapsedMs: Math.round(performance.now() - started), files: latest.files || 0, directories: latest.directories || 0,
      unreadable: latest.unreadable || 0, permissions: latest.permissions || 0, pendingDirectories: latest.pendingDirectories ?? null,
      stopRequested, scanMethod: latest.scanMethod || null, ...extra }
    publication = publication.then(async () => {
      await fs.writeFile(path.join(base, 'status.new'), JSON.stringify(status))
      await fs.rename(path.join(base, 'status.new'), path.join(base, 'status.json'))
      await fs.appendFile(path.join(base, 'progress.jsonl'), JSON.stringify(status) + '\n')
      console.log(JSON.stringify(status))
    })
    return publication
  }
  function cancel() { stopRequested = true; stopAt ||= Date.now(); Atomics.store(new Int32Array(cancellation), 0, 1); active?.postMessage({ type: 'cancel' }) }
  const input = value => { if (/^(?:stop|cancel)\s*$/i.test(String(value))) cancel() }
  process.on('SIGINT', cancel); process.stdin.on('data', input)
  let publishing = false
  const timer = setInterval(() => {
    if (syncFs.existsSync(path.join(base, 'stop.request'))) cancel()
    if (stopAt && Date.now() - stopAt > 2000) active?.terminate().catch(() => {})
    if (!publishing) { publishing = true; publish().catch(error => console.error(error.message)).finally(() => { publishing = false }) }
  }, 15000)
  async function runWorker(script, data, heapMb) {
    active = new Worker(path.join(project, script), { workerData: data, resourceLimits: { maxOldGenerationSizeMb: heapMb } })
    const worker = active
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (error, value) => { if (settled) return; settled = true; active = null; worker.terminate().catch(() => {}); error ? reject(error) : resolve(value) }
      worker.on('message', message => {
        if (message.type === 'progress') latest = message.progress
        else if (message.type === 'done') finish(null, message.state || message.result)
        else if (message.type === 'error') finish(Object.assign(Error(message.message || message.error), { code: message.code }))
      })
      worker.on('error', error => finish(error))
      worker.on('exit', code => { if (!settled) finish(Error(stopRequested ? 'Benchmark cancelled' : 'Worker exited unexpectedly: ' + code)) })
    })
  }
  console.log(JSON.stringify({ benchmarkDirectory: base, root, smoke, actualUserFileMutations: 0 }))
  try {
    await publish()
    const state = await runWorker('electron/unified-index-worker.js', { root, filename, cancellation, storageRoots, excludedRoots, profiling: process.argv.includes('--profile-native') }, 256)
    const firstIndexMs = Math.round(performance.now() - started)
    if (stopRequested) throw Error('Benchmark cancelled')
    phase = 'checking-records'; await publish()
    const reader = indexReader(filename), issueCodes = {}
    try {
      assert.equal(key(reader.state.root), key(root)); assert.equal(reader.page(root, { limit: 1 }).total, state.files)
      for (const issue of reader.issues()) issueCodes[issue.code] = (issueCodes[issue.code] || 0) + 1
    } finally { reader.close() }
    if (smoke) { assert.equal(state.files, 65); assert.equal(state.partial, false) }
    phase = 'capacity-aggregation'; latest = {}; await publish()
    const aggregateStarted = performance.now()
    const result = await runWorker('electron/capacity-worker.js', { root, indexFilename: filename, storageRoots, adviceContext: { apps: [], exclusions: [] } }, 768)
    const capacityAggregationMs = Math.round(performance.now() - aggregateStarted)
    assert.equal(result.files, state.files)
    const sourcesUnchanged = JSON.stringify(await sourceTree(project)) === JSON.stringify(before)
      && JSON.stringify(await runtimeFiles(sourceManifest?.project || project)) === JSON.stringify(runtimeBefore)
      && JSON.stringify(await harnessHashes()) === JSON.stringify(harnessBefore)
    if (sourceManifest) await verifyBaseline(sourceManifest)
    const report = { kind: 'TV-readonly-scan-benchmark-v1', completedAt: new Date().toISOString(), root, smoke, actualUserFileMutations: 0,
      runtime: { node: process.versions.node, platform: process.platform, arch: process.arch }, scanMethod: state.scanMethod || 'node',
      reusedExistingIndex: false, osCacheWasNotCleared: true, administratorRequested: false, productionRecordsUntouched: true,
      existingTVRecordCacheExcluded: true, privateVerificationFolderExcluded: true, excludedRoots, preparationMs, firstIndexMs, capacityAggregationMs,
      totalMeasuredMs: Math.round(performance.now() - started), files: state.files, directories: state.directories,
      unreadable: state.unreadable, permissionLocations: state.permissions, linksSkipped: state.linksSkipped,
      partial: state.partial, enumerationComplete: state.enumerationComplete, issueCodes, logicalBytes: result.bytes,
      measurement: result.measurement, indexBytes: (await fs.stat(filename)).size, sourcesUnchanged, sourceHashes: before }
    report.sourceRoot = project
    report.runtimeHashes = runtimeBefore
    report.harnessHashes = harnessBefore
    report.stageTimingsMs = state.timings || null
    report.nativeInternals = state.nativeProfile || null
    report.processResources = state.resources || null
    report.unmeasuredFieldsAreNull = true
    await fs.writeFile(path.join(base, 'report.json'), JSON.stringify(report, null, 2), { flag: 'wx' })
    phase = 'done'; await publish({ report: 'report.json', firstIndexMs, capacityAggregationMs, sourcesUnchanged })
    console.log(JSON.stringify({ ...report, sourceHashes: undefined, benchmarkDirectory: base }))
    if (!sourcesUnchanged) process.exitCode = 1
  } catch (error) {
    phase = stopRequested ? 'cancelled' : 'failed'
    await publish({ error: error.message, code: error.code || null })
    process.exitCode = 1
  } finally {
    clearInterval(timer); await active?.terminate(); process.stdin.off('data', input); process.stdin.pause(); process.off('SIGINT', cancel)
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
