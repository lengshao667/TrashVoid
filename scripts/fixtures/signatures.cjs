function pe(dll = true) {
  const buffer = Buffer.alloc(160)
  buffer.write('MZ'); buffer.writeUInt32LE(128, 60); buffer.write('PE\0\0', 128, 'latin1')
  buffer.writeUInt16LE(dll ? 0x2000 : 0x0002, 150)
  return buffer
}
function zip(name = 'sample.txt') {
  const encoded = Buffer.from(name)
  const local = Buffer.alloc(30 + encoded.length)
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(encoded.length, 26); encoded.copy(local, 30)
  const central = Buffer.alloc(46 + encoded.length)
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(encoded.length, 28); encoded.copy(central, 46)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(local.length, 16)
  return Buffer.concat([local, central, end])
}
module.exports = { pe, zip }
