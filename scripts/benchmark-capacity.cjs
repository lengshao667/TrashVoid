const { performance } = require('node:perf_hooks')
const { virtualFs, loadScanner } = require('./fixtures/capacity-virtual-fs.cjs')
const path = require('node:path')
const { createCapacitySession } = require('../electron/capacity-session')
const counts = (process.env.TV_BENCH_COUNTS || '100000,500000,1000000').split(',').map(Number)
const workerMode = process.argv.includes('--worker')
const filesPerDirectory = Number(process.env.TV_BENCH_FILES_PER_DIR || 10)
async function main() {
  for (const files of counts) {
    const fixture = virtualFs({ files, filesPerDirectory })
    const { scanCapacity } = workerMode ? {} : loadScanner(process.argv[2], fixture.filesystem)
    global.gc?.()
    const startMemory = process.memoryUsage().heapUsed, started = performance.now()
    let maxHeap = startMemory, ticks = 0, last = started, maxLag = 0, messages = 0, traversalMs = 0
    const timer = setInterval(() => { const now = performance.now(); maxLag = Math.max(maxLag, now - last - 20); last = now; ticks++; maxHeap = Math.max(maxHeap, process.memoryUsage().heapUsed) }, 20)
    const onProgress = p => { messages++; if (p.phase === '正在整理目录结果' && !traversalMs) traversalMs = performance.now() - started }
    const session = workerMode ? createCapacitySession(fixture.root, { onProgress, workerPath: path.resolve(__dirname, 'fixtures/capacity-benchmark-worker.cjs'), workerData: { fixture: { files, filesPerDirectory } } }) : null
    let result
    try { result = await (session ? session.result : scanCapacity(fixture.root, { onProgress })) }
    catch (error) { if (session) await session.dispose(); throw error }
    finally { clearInterval(timer) }
    if (result.files !== files || result.bytes !== files * 1024) throw Error('Benchmark counts changed')
    if (workerMode && (maxLag > 500 || result.roots.length > 30)) { await session.dispose(); throw Error('Main-thread response or page-size budget exceeded') }
    console.log(JSON.stringify({ mode: workerMode ? 'synthetic-worker-lazy' : 'synthetic-metadata', files, directories: result.directories, elapsedMs: Math.round(performance.now() - started), traversalMs: Math.round(traversalMs), maxEventLoopDelayMs: Math.round(maxLag), peakMainHeapMb: Math.round(maxHeap / 1048576), peakWorkerHeapMb: result.benchmarkPeakHeapBytes ? Math.round(result.benchmarkPeakHeapBytes / 1048576) : null, progressMessages: messages, ticks, initialRows: result.roots.length }))
    if (session) await session.dispose()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
