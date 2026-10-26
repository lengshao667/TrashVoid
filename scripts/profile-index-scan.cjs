const fs = require('node:fs/promises')
const path = require('node:path')
const { implementation } = require('./benchmark-first-index.cjs')

async function main() {
  const root = process.argv[2], limit = Number(process.argv[3] || 5000)
  if (!path.isAbsolute(root || '') || !Number.isInteger(limit) || limit < 32 || limit > 10000) throw Error('Provide an absolute local diagnostic root and 32–10000 directory limit')
  const directory = await fs.mkdtemp('D:\\Download\\trashvoid-index-profile-'), filename = path.join(directory, 'diagnostic.sqlite')
  await fs.writeFile(path.join(directory, 'owner.json'), JSON.stringify({ kind: 'TV-index-profile-v1', root, limit, filename: 'diagnostic.sqlite' }), { flag: 'wx' })
  const target = implementation(), controller = new AbortController()
  let latest = {}, stoppedAtLimit = false, errorCode
  await target.storage.inspectStoragePath(root)
  const began = performance.now()
  try {
    await target.scan(root, filename, { io: target.io, native: !process.argv.includes('--node-only'), signal: controller.signal, onProgress: progress => {
      latest = progress
      if (progress.directories >= limit) { stoppedAtLimit = true; controller.abort() }
    } })
  } catch (error) {
    errorCode = error.code
    if (!stoppedAtLimit || error.code !== 'ABORT_ERR') throw error
  }
  const report = { kind: 'TV-index-profile-v1', root, limitedDiagnostic: true, stoppedAtLimit, errorCode,
    elapsedMs: Math.round(performance.now() - began), observed: latest, calls: target.calls,
    cumulativeTimingsMs: Object.fromEntries(Object.entries(target.timings).map(([key, value]) => [key, Math.round(value)])),
    nativeProbeBatches: target.storage.storageProbeDiagnostics?.(), asyncTimingsOverlap: true, actualUserFileMutations: 0, productionRecordsUntouched: true }
  await fs.writeFile(path.join(directory, 'profile.json'), JSON.stringify(report, null, 2), { flag: 'wx' })
  console.log(JSON.stringify({ ...report, directory }))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
