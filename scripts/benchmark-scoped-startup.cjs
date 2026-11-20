const { revealWorkspaceTools } = require('./fixtures/workspace-nav.cjs')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { verifyBaseline, sourceTree } = require('./benchmark-first-index.cjs')
async function run() {
  const manifestFile = process.argv[2]
  if (!path.isAbsolute(manifestFile || '')) throw Error('Pass the absolute frozen source.json manifest')
  const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8')); await verifyBaseline(manifest)
  const current = path.resolve(__dirname, '..'), currentFiles = await sourceTree(current)
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-startup-comparison-')), data = path.join(base, 'samples')
  await fs.mkdir(data)
  for (let group = 0; group < 50; group++) {
    const directory = path.join(data, 'folder-' + group); await fs.mkdir(directory)
    await Promise.all(Array.from({ length: 100 }, (_, item) => fs.writeFile(path.join(directory, 'sample-' + item + '.tmp'), 'isolated metadata sample')))
  }
  const report = { kind: 'TV-scoped-startup-comparison-v1', base, sampleFiles: 5000, nativeEnumeration: true, pairs: [],
    controlledComparison: 'Fresh app profiles; same warmed sample dataset; retired volume roots retargeted to samples only; install catalogs and journal disabled equally; hidden QA windows.',
    limitations: 'Observed descendant CPU and process I/O may miss short-lived children. Process I/O includes pipes, not just physical disk. Disk counters are noisy whole-machine samples. No filesystem cache clearing; not a real-volume duration estimate.',
    baseline: manifestFile, currentFiles }
  const output = path.join(base, 'report.json')
  for (let round = 0; round < 3; round++) {
    const order = round % 2 ? ['after', 'before'] : ['before', 'after']
    for (const label of order) {
      const source = label === 'before' ? manifest.snapshotDirectory : current
      const profile = path.join(base, label + '-' + round); await fs.mkdir(profile)
      const config = path.join(base, 'sampler-config.json'), stop = path.join(base, 'sampler-stop')
      await fs.rm(config, { force: true }); await fs.rm(stop, { force: true })
      const sampler = spawn(path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', path.join(__dirname, 'fixtures/startup-process-sampler.ps1'), '-Directory', base], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = '', stderr = ''; sampler.stdout.on('data', data => { stdout += data }); sampler.stderr.on('data', data => { stderr += data })
      const sampled = new Promise((resolve, reject) => { sampler.on('error', reject); sampler.on('close', code => code === 0 ? resolve() : reject(Error(stderr || 'Sampler failed'))) })
      sampled.catch(() => {})
      const env = { ...process.env, TV_STARTUP_ROOT: base, TV_STARTUP_SOURCE: source, TV_STARTUP_PROFILE: profile }
      delete env.ELECTRON_RUN_AS_NODE; delete env.VITE_DEV_SERVER_URL
      let electron
      const started = performance.now()
      try {
        electron = await _electron.launch({ executablePath: path.resolve(require('../package.json').build.electronDist, 'electron.exe'), args: [path.join(__dirname, 'fixtures/startup-benchmark-main.cjs')], env })
        await fs.writeFile(config, JSON.stringify({ pid: electron.process().pid }), { flag: 'wx' })
        const page = await electron.firstWindow(); page.setDefaultTimeout(30000)
        await page.evaluate(() => localStorage.setItem('trashvoid-onboarding-v1', 'done'))
        // Close only the guide, never a scanning dialog or busy overlay.
        if (await page.locator('.first-guide').count()) await page.keyboard.press('Escape')
        await revealWorkspaceTools(page)
        await page.locator('.workspace-nav-links').getByRole('button', { name: '设置', exact: true }).click()
        await page.locator('.workspace-panel').waitFor()
        const interactiveMs = performance.now() - started
        while (performance.now() - started < 10000) await new Promise(resolve => setTimeout(resolve, 100))
        const trace = await electron.evaluate(() => global.startupTrace)
        await fs.writeFile(path.join(base, `${label}-${round}-trace.json`), JSON.stringify(trace, null, 2))
        assert.deepEqual(trace.violations, [])
        assert.deepEqual(trace.errors, [])
        if (label === 'before') { assert.ok(trace.scans.length > 0); assert.ok(trace.completedFiles.every(value => value === 5000)); assert.equal(trace.scans.length, trace.completedFiles.length) }
        else assert.equal(trace.scans.length, 0, 'candidate startup must not enumerate samples or any volume')
        await fs.writeFile(stop, 'stop', { flag: 'wx' }); await sampled
        const measurements = JSON.parse(stdout); assert.ok(measurements.samples > 1 && measurements.observedProcesses > 0)
        const result = { label, round, interactiveMs, observationMs: performance.now() - started, trace, measurements }
        report.pairs.push(result); await fs.writeFile(output, JSON.stringify(report, null, 2))
        console.log(JSON.stringify({ label, round, interactiveMs, scans: trace.scans.length, cpuMs: measurements.cpuMs, processReadBytesIncludingPipes: measurements.processReadBytesIncludingPipes, output }))
      } finally {
        // These are exact generated paths inside this benchmark's own directory.
        await fs.writeFile(config, JSON.stringify({ pid: electron?.process().pid || process.pid })).catch(() => {})
        await fs.writeFile(stop, 'stop').catch(() => {}); await sampled.catch(() => {})
        if (electron) await electron.close()
      }
    }
  }
  await verifyBaseline(manifest); assert.deepEqual(await sourceTree(current), currentFiles, 'source changed during measurement')
  const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
  report.summary = Object.fromEntries(['before', 'after'].map(label => {
    const rows = report.pairs.filter(row => row.label === label)
    return [label, { interactiveMedianMs: median(rows.map(row => row.interactiveMs)), observedCpuMedianMs: median(rows.map(row => row.measurements.cpuMs)),
      processReadMedianBytesIncludingPipes: median(rows.map(row => row.measurements.processReadBytesIncludingPipes)), startupScans: rows.map(row => row.trace.scans.length) }]
  }))
  report.passed = true; await fs.writeFile(output, JSON.stringify(report, null, 2)); console.log(JSON.stringify({ passed: true, summary: report.summary, output }))
}
run().catch(error => { console.error(error); process.exitCode = 1 })
