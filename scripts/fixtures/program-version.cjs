function padded(buffer) {
  return Buffer.concat([buffer, Buffer.alloc((4 - buffer.length % 4) % 4)])
}
function versionBlock(key, value = Buffer.alloc(0), children = [], text = false) {
  const header = Buffer.alloc(6)
  const title = Buffer.from(key + '\0', 'utf16le')
  const body = Buffer.concat([padded(Buffer.concat([header, title])), padded(value), ...children.map(padded)])
  body.writeUInt16LE(body.length, 0)
  body.writeUInt16LE(text ? value.length / 2 : value.length, 2)
  body.writeUInt16LE(text ? 1 : 0, 4)
  return body
}
function versionResource(fields, { secondLanguage } = {}) {
  const table = (values, language) => versionBlock(language, Buffer.alloc(0), Object.entries(values).map(([key, value]) =>
    versionBlock(key, Buffer.from(value + '\0', 'utf16le'), [], true)))
  const tables = [table(fields, '040904b0')]
  if (secondLanguage) tables.push(table(secondLanguage, '080404b0'))
  return versionBlock('VS_VERSION_INFO', Buffer.alloc(52), [versionBlock('StringFileInfo', Buffer.alloc(0), tables)])
}
function versionPe(fields, { dll = false, pe64 = false, rawOffset = 512, secondLanguage } = {}) {
  const resource = versionResource(fields, { secondLanguage })
  const rawSize = Math.ceil((128 + resource.length) / 512) * 512
  const buffer = Buffer.alloc(rawOffset + rawSize), pe = 128, optional = pe + 24, optionalSize = pe64 ? 240 : 224
  buffer.write('MZ', 0); buffer.writeUInt32LE(pe, 60); buffer.write('PE\0\0', pe, 'latin1')
  buffer.writeUInt16LE(pe64 ? 0x8664 : 0x14c, pe + 4); buffer.writeUInt16LE(1, pe + 6)
  buffer.writeUInt16LE(optionalSize, pe + 20); buffer.writeUInt16LE(dll ? 0x2000 : 2, pe + 22)
  buffer.writeUInt16LE(pe64 ? 0x20b : 0x10b, optional)
  const directory = optional + (pe64 ? 112 : 96)
  buffer.writeUInt32LE(16, directory - 4); buffer.writeUInt32LE(0x1000, directory + 16); buffer.writeUInt32LE(rawSize, directory + 20)
  const section = optional + optionalSize
  buffer.write('.rsrc', section); buffer.writeUInt32LE(rawSize, section + 8); buffer.writeUInt32LE(0x1000, section + 12)
  buffer.writeUInt32LE(rawSize, section + 16); buffer.writeUInt32LE(rawOffset, section + 20)
  for (const [at, id, address] of [[0, 16, 0x80000020], [0x20, 1, 0x80000040], [0x40, 0x409, 0x60]]) {
    buffer.writeUInt16LE(1, rawOffset + at + 14); buffer.writeUInt32LE(id, rawOffset + at + 16); buffer.writeUInt32LE(address, rawOffset + at + 20)
  }
  buffer.writeUInt32LE(0x1080, rawOffset + 0x60); buffer.writeUInt32LE(resource.length, rawOffset + 0x64)
  resource.copy(buffer, rawOffset + 128)
  return buffer
}
module.exports = { versionPe, versionResource }
