const { TextDecoder } = require('node:util')

const MAGIC = 0x31465654 // TVF1, little endian
const HEADER_BYTES = 12, MAX_PAYLOAD = 1024 * 1024, MAX_RECORDS = 512
const utf8 = new TextDecoder('utf-8', { fatal: true })
const invalid = () => Error('原生扫描二进制帧无效，原记录保持不变。')

function decodeEntries(payload, count) {
  let offset = 0
  const items = new Array(count)
  for (let index = 0; index < count; index++) {
    if (offset + 71 > payload.length) throw invalid()
    const flags = payload[offset], extended = Boolean(flags & 2), id = payload.readBigUInt64LE(offset + 1), parent = payload.readBigUInt64LE(offset + 9)
    const nameBytes = payload.readUInt16LE(offset + 17) * 2
    if ((flags & ~3) || id < 1n || id > BigInt(Number.MAX_SAFE_INTEGER) || parent > BigInt(Number.MAX_SAFE_INTEGER) || !nameBytes || offset + 71 + nameBytes + (extended ? 8 : 0) > payload.length) throw invalid()
    // UTF-16 code units preserve Windows names, including unpaired surrogates.
    const name = payload.toString('utf16le', offset + 19, offset + 19 + nameBytes)
    offset += 19 + nameBytes
    const attributes = payload.readUInt32LE(offset), dev = BigInt(payload.readUInt32LE(offset + 4))
    let ino = payload.readBigUInt64LE(offset + 8)
    const shift = extended ? 8 : 0
    if (extended) { const high = payload.readBigUInt64LE(offset + 16); if (!high) throw invalid(); ino |= high << 64n }
    const size = payload.readBigInt64LE(offset + 16 + shift), links = BigInt(payload.readUInt32LE(offset + 24 + shift))
    const birth = payload.readBigInt64LE(offset + 28 + shift), mtime = payload.readBigInt64LE(offset + 36 + shift), ctime = payload.readBigInt64LE(offset + 44 + shift)
    offset += 52 + shift
    items[index] = { type: 'entry', id: Number(id), parent: Number(parent), name, fresh: Boolean(flags & 1), attributes, stat: [dev, ino, size, links, birth, mtime, ctime] }
  }
  if (offset !== payload.length) throw invalid()
  return { type: 'binaryEntries', items }
}

function createFrameDecoder() {
  let pending = Buffer.alloc(0)
  return {
    push(chunk) {
      if (!Buffer.isBuffer(chunk)) throw invalid()
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk
      const frames = []
      while (pending.length >= HEADER_BYTES) {
        const kind = pending[4], count = pending.readUInt16LE(6), length = pending.readUInt32LE(8)
        if (pending.readUInt32LE(0) !== MAGIC || pending[5] !== 0 || !length || length > MAX_PAYLOAD ||
          (kind === 1 ? count !== 0 : kind !== 2 || count < 1 || count > MAX_RECORDS || length < count * 73)) throw invalid()
        if (pending.length < HEADER_BYTES + length) break
        const payload = pending.subarray(HEADER_BYTES, HEADER_BYTES + length)
        frames.push(kind === 1 ? JSON.parse(utf8.decode(payload)) : decodeEntries(payload, count))
        pending = pending.subarray(HEADER_BYTES + length)
      }
      return frames
    },
    finish() { if (pending.length) throw invalid() }
  }
}

module.exports = { createFrameDecoder, MAGIC, HEADER_BYTES, MAX_PAYLOAD, MAX_RECORDS }
