const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const identity = stat => `${stat.dev}:${stat.ino}:${stat.birthtimeNs || 0n}`

function createRecordFile(filename) {
  const fd = fs.openSync(filename, 'wx', 0o600)
  fs.closeSync(fd)
  claimCopiedRecord(filename)
}
function claimCopiedRecord(filename) {
  const marker = filename + '.pending.json'
  if (!fs.existsSync(marker)) return
  if (fs.lstatSync(marker).isSymbolicLink()) throw Error('扫描记录标记包含链接。')
  const value = JSON.parse(fs.readFileSync(marker, 'utf8'))
  if (value.kind !== 'TV-unified-record-pending-v1' || value.file !== path.basename(filename)) throw Error('扫描记录归属无法确认。')
  const temporary = marker + '.' + randomUUID() + '.new'
  fs.writeFileSync(temporary, JSON.stringify({ ...value, identity: identity(fs.lstatSync(filename, { bigint: true })) }), { flag: 'wx', mode: 0o600 })
  fs.renameSync(temporary, marker)
}
function recordOwnership(filename) {
  const marker = filename + '.pending.json'
  if (!fs.existsSync(marker)) return null
  if (fs.lstatSync(marker).isSymbolicLink()) return false
  try {
    const value = JSON.parse(fs.readFileSync(marker, 'utf8'))
    if (value.kind !== 'TV-unified-record-pending-v1' || value.file !== path.basename(filename) || !value.identity) return false
    const stat = fs.lstatSync(filename, { bigint: true })
    return stat.isFile() && !stat.isSymbolicLink() && identity(stat) === value.identity
  } catch { return false }
}
module.exports = { createRecordFile, claimCopiedRecord, recordOwnership, identity }
