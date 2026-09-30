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
// ZIP64 container: EOCD uses sentinel values and the real directory location lives in the
// ZIP64 EOCD record, found through the ZIP64 locator. Needed for .msix/.appx (0/65535 bug).
function zip64(names = ['AppxManifest.xml']) {
  const entries = names.map(name => {
    const encoded = Buffer.from(name)
    const local = Buffer.alloc(30 + encoded.length)
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(encoded.length, 26); encoded.copy(local, 30)
    const central = Buffer.alloc(46 + encoded.length)
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(encoded.length, 28); encoded.copy(central, 46)
    return { local, central }
  })
  const localPart = Buffer.concat(entries.map(entry => entry.local))
  const centralPart = Buffer.concat(entries.map(entry => entry.central))
  const body = Buffer.concat([localPart, centralPart])
  const cdSize = centralPart.length
  const cdOffset = localPart.length
  const zip64End = Buffer.alloc(56)
  zip64End.writeUInt32LE(0x06064b50, 0)
  zip64End.writeBigUInt64LE(44n, 4)
  zip64End.writeUInt16LE(45, 12); zip64End.writeUInt16LE(45, 14)
  zip64End.writeBigUInt64LE(BigInt(entries.length), 24)
  zip64End.writeBigUInt64LE(BigInt(entries.length), 32)
  zip64End.writeBigUInt64LE(BigInt(cdSize), 40)
  zip64End.writeBigUInt64LE(BigInt(cdOffset), 48)
  const locator = Buffer.alloc(20)
  locator.writeUInt32LE(0x07064b50, 0)
  locator.writeBigUInt64LE(BigInt(body.length), 8)
  locator.writeUInt32LE(1, 16)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0xffff, 8); end.writeUInt16LE(0xffff, 10)
  end.writeUInt32LE(0xffffffff, 12); end.writeUInt32LE(0xffffffff, 16)
  return Buffer.concat([body, zip64End, locator, end])
}
// Minimal but structurally valid Compound File Binary (OLE2) with the given directory
// stream names. `major = 3` uses 512-byte sectors, `major = 4` uses 4096-byte sectors and
// a 4096-byte header (the geometry that trips up naive 512-multiple offset math).
// `fatSectors` grows the FAT ahead of the directory. A large value pushes the file past
// HEADER_LIMIT and reproduces the read-budget blind spot where an eager whole-FAT read used to
// starve the directory read and downgrade a genuine .msi to `unknown`.
function compound(names = ['WordDocument'], { major = 3, fatSectors = 1 } = {}) {
  const sectorSize = major === 4 ? 4096 : 512
  const headerSize = sectorSize
  const entriesPerSector = sectorSize / 128
  const entries = [['Root Entry', 5], ...names.map(name => [name, 2])]
  // Grow the directory over as many sectors as the entries need and chain them in the FAT.
  const dirSectorCount = Math.max(1, Math.ceil(entries.length / entriesPerSector))
  const directory = Buffer.alloc(dirSectorCount * sectorSize)
  entries.forEach(([name, type], index) => {
    const offset = index * 128
    const encoded = Buffer.from(name, 'utf16le')
    encoded.copy(directory, offset)
    directory.writeUInt16LE(encoded.length + 2, offset + 64)
    directory.writeUInt8(type, offset + 66)
  })
  // Layout: header, then `fatSectors` FAT sectors (physical sectors 0..fatSectors-1), then the
  // directory sectors (physical sectors fatSectors..). The DIFAT points at the FAT sectors.
  const firstDirSector = fatSectors
  const fat = Buffer.alloc(fatSectors * sectorSize, 0xff)
  fat.writeUInt32LE(0xfffffffd, 0)
  for (let i = 0; i < dirSectorCount; i++) {
    const sector = firstDirSector + i
    const next = i + 1 < dirSectorCount ? sector + 1 : 0xfffffffe
    fat.writeUInt32LE(next, sector * 4)
  }
  const header = Buffer.alloc(headerSize)
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(header, 0)
  header.writeUInt16LE(0x003e, 24); header.writeUInt16LE(major, 26)
  header.writeUInt16LE(0xfffe, 28)
  header.writeUInt16LE(major === 4 ? 12 : 9, 30)
  header.writeUInt16LE(6, 32)
  header.writeUInt32LE(major === 4 ? dirSectorCount : 0, 40)
  header.writeUInt32LE(fatSectors, 44)
  header.writeUInt32LE(firstDirSector, 48)
  header.writeUInt32LE(4096, 56)
  header.writeUInt32LE(0xfffffffe, 60)
  header.writeUInt32LE(0, 64)
  header.writeUInt32LE(0xfffffffe, 68)
  header.writeUInt32LE(0, 72)
  for (let i = 0; i < 109; i++) header.writeUInt32LE(i < fatSectors ? i : 0xffffffff, 76 + i * 4)
  return Buffer.concat([header, fat, directory])
}
// Windows Installer stores table-stream names with a 6-bit, base64-like encoding (tables carry a
// leading U+4840 marker), never as plain text. This reproduces that encoder exactly so a fixture
// can carry a genuine MSI table stream. Inverse of decodeMsiName in file-signature.js; verified
// against the published vectors: msiName('_Columns') => "\u4840\u3b3f\u43f2\u4438\u45b1" and
// msiName('_Tables') => "\u4840\u3f7f\u4164\u422f\u4836".
const MSI_TABLE_PREFIX = '\u4840'
function msiToBase64(character) {
  const code = character.charCodeAt(0)
  if (code >= 0x30 && code <= 0x39) return code - 0x30
  if (code >= 0x41 && code <= 0x5a) return 10 + code - 0x41
  if (code >= 0x61 && code <= 0x7a) return 36 + code - 0x61
  if (character === '.') return 62
  if (character === '_') return 63
  return null
}
function msiName(name, isTable = true) {
  const characters = [...name]
  let output = isTable ? MSI_TABLE_PREFIX : ''
  for (let index = 0; index < characters.length;) {
    const first = msiToBase64(characters[index])
    if (first === null) { output += characters[index]; index++; continue }
    const second = index + 1 < characters.length ? msiToBase64(characters[index + 1]) : null
    if (second !== null) { output += String.fromCharCode(0x3800 + (second << 6) + first); index += 2 }
    else { output += String.fromCharCode(0x4800 + first); index++ }
  }
  return output
}
// Structurally valid bitmap: reserved field zero and pixel data starting past the 14-byte
// file header plus a 40-byte DIB header.
function bmp(width = 1, height = 1) {
  const pixelBytes = 4
  const buffer = Buffer.alloc(54 + pixelBytes)
  buffer.write('BM', 0, 'latin1')
  buffer.writeUInt32LE(buffer.length, 2)
  buffer.writeUInt32LE(54, 10)
  buffer.writeUInt32LE(40, 14)
  buffer.writeInt32LE(width, 18)
  buffer.writeInt32LE(height, 22)
  buffer.writeUInt16LE(1, 26)
  buffer.writeUInt16LE(32, 28)
  buffer.writeUInt32LE(pixelBytes, 34)
  return buffer
}
// Single stored entry plus a trailing file comment of an exact byte length. Needed to exercise
// the end-of-central-directory search when a long comment pushes the record out of a small
// tail window.
function zipWithComment(name, payloadBytes, commentBytes) {
  const encoded = Buffer.from(name)
  const data = Buffer.alloc(payloadBytes, 0x5a)
  const local = Buffer.alloc(30 + encoded.length)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(encoded.length, 26)
  local.writeUInt32LE(data.length, 18)
  local.writeUInt32LE(data.length, 22)
  encoded.copy(local, 30)
  const central = Buffer.alloc(46 + encoded.length)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt32LE(data.length, 20)
  central.writeUInt32LE(data.length, 24)
  central.writeUInt16LE(encoded.length, 28)
  encoded.copy(central, 46)
  const end = Buffer.alloc(22 + commentBytes)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(local.length + data.length, 16)
  end.writeUInt16LE(commentBytes, 20)
  for (let i = 22; i < end.length; i++) end[i] = 0x41 // 'A' filler, never a false EOCD hit
  return Buffer.concat([local, data, central, end])
}
module.exports = { pe, zip, zip64, compound, msiName, bmp, zipWithComment }
