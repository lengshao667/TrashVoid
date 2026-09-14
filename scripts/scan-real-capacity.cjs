const fs = require('node:fs/promises')
const path = require('node:path')
const { scanCapacity } = require('../electron/capacity-scanner')
const { listDrives } = require('../electron/scanner')
async function main() {
  const letter = (process.argv[2] || 'D:').toUpperCase()
  const disk = listDrives().find(item => item.letter === letter)
  if (!disk) throw new Error('Disk not available')
  let lastLog = 0
  const result = await scanCapacity(`${letter}\\`, { onProgress: p => {
    if (Date.now() - lastLog >= 15000) { lastLog = Date.now(); console.log(JSON.stringify({ files: p.files, directories: p.directories, gb: +(p.bytes / 1024 ** 3).toFixed(2), unreadable: p.unreadable, pending: p.pendingDirectories })) }
  } })
  const currentDisk = listDrives().find(item => item.letter === letter)
  const output = path.resolve(__dirname, '../build/capacity-qa')
  await fs.mkdir(output, { recursive: true })
  await fs.writeFile(path.join(output, `real-${letter[0]}.json`), JSON.stringify({ ...result, drive: currentDisk, usedSpaceDifference: currentDisk.usedBytes - result.bytes }, null, 2))
  console.log(JSON.stringify({ complete: !result.cancelled, files: result.files, directories: result.directories, bytes: result.bytes, systemUsed: currentDisk.usedBytes, unreadable: result.unreadable, linksSkipped: result.linksSkipped, hardlinksDeduplicated: result.duplicateLinks, rootCount: result.roots.length, elapsedMs: result.elapsedMs, output }))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
