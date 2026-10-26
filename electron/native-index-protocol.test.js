const test = require('node:test')
const assert = require('node:assert/strict')
const { createFrameDecoder, MAGIC, HEADER_BYTES, MAX_PAYLOAD } = require('./native-index-protocol')
const { nativeStat } = require('./native-index-scan')

function frame(payload, count = 0, kind = 1) {
  const header = Buffer.alloc(HEADER_BYTES)
  header.writeUInt32LE(MAGIC); header[4] = kind; header.writeUInt16LE(count, 6); header.writeUInt32LE(payload.length, 8)
  return Buffer.concat([header, payload])
}
function entry(name, id = 2n, parent = 1n) {
  const bytes = Buffer.from(name, 'utf16le'), data = Buffer.alloc(71 + bytes.length)
  data[0] = 0; data.writeBigUInt64LE(id, 1); data.writeBigUInt64LE(parent, 9); data.writeUInt16LE(name.length, 17); bytes.copy(data, 19)
  const at = 19 + bytes.length
  data.writeUInt32LE(32, at); data.writeUInt32LE(0xffffffff, at + 4)
  data.writeBigUInt64LE(0xfffffffffffffffen, at + 8); data.writeBigInt64LE(4294967313n, at + 16); data.writeUInt32LE(2, at + 24)
  data.writeBigInt64LE(0n, at + 28); data.writeBigInt64LE(116444736000000001n, at + 36); data.writeBigInt64LE(116444736000000002n, at + 44)
  return data
}

test('Binary frames preserve exact identities, times and UTF-16 names across every pipe split', () => {
  const names = ['中文_😀_百分号%_quote\".tmp', 'unpaired-\ud800-\udfff.tmp']
  const wire = frame(Buffer.concat(names.map(name => entry(name))), 2, 2)
  for (let split = 1; split < wire.length; split++) {
    const decoder = createFrameDecoder(), values = [...decoder.push(wire.subarray(0, split)), ...decoder.push(wire.subarray(split))]
    decoder.finish(); assert.equal(values.length, 1)
    assert.deepEqual(values[0].items.map(row => row.name), names)
    const stat = nativeStat(values[0].items[0])
    assert.equal(stat.dev, 0xffffffffn); assert.equal(stat.ino, 0xfffffffffffffffen)
    assert.equal(stat.size, 4294967313n); assert.equal(stat.nlink, 2n); assert.equal(stat.mtimeNs, 100n); assert.equal(stat.ctimeNs, 200n)
    assert.equal(stat.birthtimeNs, -11644473600000000000n)
  }
  const decoder = createFrameDecoder(), values = []
  for (const byte of wire) values.push(...decoder.push(Buffer.from([byte])))
  decoder.finish(); assert.equal(values.length, 1)
})

test('Truncated, inconsistent, oversized, unknown and invalid-number frames fail closed', () => {
  const good = frame(entry('one.tmp'), 1, 2)
  for (let length = 1; length < good.length; length++) {
    const decoder = createFrameDecoder(); decoder.push(good.subarray(0, length)); assert.throws(() => decoder.finish(), /二进制帧/)
  }
  const bad = modify => { const value = Buffer.from(good); modify(value); return value }
  for (const wire of [
    bad(value => value[3]++), bad(value => value[4] = 3), bad(value => value[5] = 1),
    bad(value => value.writeUInt16LE(513, 6)), bad(value => value.writeUInt16LE(2, 6)),
    bad(value => value.writeUInt32LE(MAX_PAYLOAD + 1, 8)),
    bad(value => value.writeUInt32LE(value.length - HEADER_BYTES - 1, 8)),
    bad(value => value.writeUInt16LE(65535, HEADER_BYTES + 17)),
    frame(entry('one.tmp', 0n), 1, 2), frame(entry('one.tmp', 1n << 53n), 1, 2), frame(entry('one.tmp', 2n, 1n << 53n), 1, 2),
    frame(Buffer.concat([entry('one.tmp'), Buffer.from([0])]), 1, 2)
  ]) assert.throws(() => createFrameDecoder().push(wire), /二进制帧/)
  const decoder = createFrameDecoder(), overreported = bad(value => value.writeUInt32LE(value.length, 8))
  assert.deepEqual(decoder.push(overreported), []); assert.throws(() => decoder.finish(), /二进制帧/)
  const first = entry('valid.tmp'), last = entry('invalid.tmp', 1n << 53n)
  assert.throws(() => createFrameDecoder().push(frame(Buffer.concat([first, last]), 2, 2)), /二进制帧/)
})

test('Control frames are versioned, bounded, strict UTF-8 and may share a pipe chunk', () => {
  const decoder = createFrameDecoder(), ready = frame(Buffer.from('{"type":"ready"}')), done = frame(Buffer.from('{"type":"done"}'))
  assert.deepEqual(decoder.push(Buffer.concat([ready, done])).map(value => value.type), ['ready', 'done']); decoder.finish()
  assert.throws(() => createFrameDecoder().push(frame(Buffer.from([0xff]))))
  assert.throws(() => createFrameDecoder().push(frame(Buffer.from('{}'), 1, 1)), /二进制帧/)
  assert.throws(() => nativeStat({ attributes: 32, stat: [1n, 1n, 1n, 1n, 1n << 63n, 0n, 0n] }), /有效范围/)
})
