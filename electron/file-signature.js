const fs = require('node:fs/promises')
const path = require('node:path')
const { readPeVersionInfo } = require('./program-version')
const { storageContext } = require('./cloud-storage')
const { inspectStoragePath } = require('./file-storage-state')

const HEADER_LIMIT = 66000
// Compound-file (OLE2) directories are read from wherever the header points and the FAT is only
// consulted lazily to follow the chain, so they get their own allowance instead of sharing the
// byte-prefix budget. It is still a hard cap: the whole file is never read (a large .msi can be
// hundreds of megabytes), and a real directory walk needs only a few dozen kilobytes.
const OLE2_LIMIT = 1 << 20
const SKIP_ROLES = new Set(['security-data', 'account-data', 'chat-data', 'cloud-data', 'remote-data', 'system-data', 'medical-data'])
const OLE2_MAGIC = 'd0cf11e0a1b11ae1'
const ZIP_EOCD = 0x06054b50
const ZIP64_EOCD = 0x06064b50
const ZIP64_LOCATOR = 0x07064b50
const ZIP_CENTRAL = 0x02014b50
// Widest possible end-of-central-directory record: 22 header bytes plus the longest comment.
const ZIP_TAIL_MAX = 22 + 65535

// Closed containers whose real type is decided by a central-directory entry name.
// Order matters: Office first (existing behaviour), then other installers, then resources.
const ZIP_ENTRY_RULES = [
  { test: name => name === 'word/document.xml' || name === 'xl/workbook.xml' || name === 'ppt/presentation.xml',
    kind: 'document', label: 'Office 文档（ZIP 容器）', evidence: 'ZIP 中央目录与 Office 文档条目' },
  { test: name => name === 'AndroidManifest.xml' || name === 'classes.dex',
    kind: 'installer', label: 'Android 应用包（APK）', evidence: 'ZIP 中央目录与 Android 清单或字节码条目' },
  { test: name => name === 'AppxManifest.xml',
    kind: 'installer', label: 'MSIX/Appx 应用包', evidence: 'ZIP 中央目录与 AppxManifest.xml 条目' },
  { test: name => name === 'extension.vsixmanifest',
    kind: 'installer', label: 'Visual Studio 扩展包（VSIX）', evidence: 'ZIP 中央目录与 VSIX 清单条目' },
  { test: name => /\.nuspec$/i.test(name),
    kind: 'installer', label: 'NuGet 软件包', evidence: 'ZIP 中央目录与 .nuspec 清单条目' },
  { test: name => name === 'META-INF/MANIFEST.MF',
    kind: 'program-resource', label: 'Java 归档（JAR）', evidence: 'ZIP 中央目录与 META-INF/MANIFEST.MF 条目' },
  { test: name => name === 'META-INF/container.xml',
    kind: 'document', label: '电子书（EPUB）', evidence: 'ZIP 中央目录与 META-INF/container.xml 条目' },
  { test: name => /\.dist-info\//i.test(name),
    kind: 'program-resource', label: 'Python 软件包（wheel）', evidence: 'ZIP 中央目录与 .dist-info 目录条目' }
]

function sameFile(a, b) { return a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.ino === b.ino && a.dev === b.dev }

// A real bitmap stores its pixel data after a 14-byte file header plus a DIB header, and the
// reserved field is zero. Requiring both removes the "any file starting with BM" false hit.
function isBitmapHeader(buffer, fileSize) {
  if (buffer.length < 26) return false
  if (buffer.readUInt32LE(6) !== 0) return false
  const declaredSize = buffer.readUInt32LE(2)
  const dataOffset = buffer.readUInt32LE(10)
  const dibSize = buffer.readUInt32LE(14)
  if (![12, 40, 52, 56, 108, 124].includes(dibSize) || dataOffset < 14 + dibSize ||
      dataOffset >= declaredSize || declaredSize > fileSize) return false
  const core = dibSize === 12
  if (!core && buffer.length < 54) return false
  const width = core ? buffer.readUInt16LE(18) : buffer.readInt32LE(18)
  const height = core ? buffer.readUInt16LE(20) : buffer.readInt32LE(22)
  const planes = buffer.readUInt16LE(core ? 22 : 26)
  const bits = buffer.readUInt16LE(core ? 24 : 28)
  const compression = core ? 0 : buffer.readUInt32LE(30)
  if (width <= 0 || !height || planes !== 1 ||
      (![1, 4, 8, 16, 24, 32].includes(bits) && !(bits === 0 && [4, 5].includes(compression)))) return false
  if (compression === 0) {
    const pixels = Math.ceil(width * bits / 32) * 4 * Math.abs(height)
    if (!Number.isSafeInteger(pixels) || pixels > declaredSize - dataOffset) return false
  }
  return true
}

// Windows Installer stores every table-stream name with a 6-bit, base64-like encoding and marks
// tables with a leading U+4840, so a plain-text search for "!_StringData" never matches (the name
// is simply not stored as text). The codec below inverts that encoding; it is verified against the
// published vectors U+4840 U+3B3F U+43F2 U+4438 U+45B1 => "_Columns" and
// U+4840 U+3F7F U+4164 U+422F U+4836 => "_Tables". Decoding the directory names lets us look for
// real table streams instead of inferring them from a code-point band.
const MSI_TABLE_PREFIX = 0x4840
function msiBase64(value) {
  if (value >= 0 && value <= 9) return String.fromCharCode(0x30 + value)
  if (value >= 10 && value <= 35) return String.fromCharCode(0x41 + value - 10)
  if (value >= 36 && value <= 61) return String.fromCharCode(0x61 + value - 36)
  if (value === 62) return '.'
  if (value === 63) return '_'
  return ''
}
function decodeMsiName(name) {
  const units = [...name]
  let start = 0
  let isTable = false
  if (units.length && units[0].charCodeAt(0) === MSI_TABLE_PREFIX) { isTable = true; start = 1 }
  let decoded = ''
  for (let index = start; index < units.length; index++) {
    const unit = units[index].charCodeAt(0)
    if (unit >= 0x3800 && unit < 0x4800) {
      const value = unit - 0x3800
      decoded += msiBase64(value & 0x3f) + msiBase64(value >> 6)
    } else if (unit >= 0x4800 && unit < 0x4840) {
      decoded += msiBase64(unit - 0x4800)
    } else {
      decoded += units[index]
    }
  }
  return { name: decoded, isTable }
}
// A summary stream and the MSI system tables are also present in databases that merely share the
// MSI layout (the Windows Installer ICE validation database stores _SchemaData/_ICESequence and
// Binary.msiice.dll). Those databases cannot install anything, so at least one install-defining
// table is required before the file is called an installation package.
const MSI_SYSTEM_TABLES = ['_StringData', '_Tables', '_Columns']
const MSI_INSTALL_TABLES = [
  'Directory', 'Component', 'Feature', 'File', 'Media',
  'InstallExecuteSequence', 'InstallUISequence', 'AdminExecuteSequence', 'AdvtExecuteSequence'
]

// Locate the End Of Central Directory, then re-type the container from its entry names.
// Two things matter here and both have bitten this code before:
//   1. Every window is anchored to the END of the file. The EOCD record carries the length of
//      the trailing comment, so the record can only be validated with an exact length check
//      (`i + 22 + commentLen === buffer.length`), and that check is only meaningful when the
//      buffer really is the tail of the file. Anchoring the window start at `fileSize - length`
//      keeps the two consistent.
//   2. The windows share one read budget with the central-directory read that follows, so they
//      are clamped to what is left. A commented .docx of a few hundred kilobytes previously
//      consumed the whole allowance and then truncated the EOCD window, which made the exact
//      check impossible to satisfy and silently downgraded Office documents to plain archives.
//      Grow the tail using only unseen bytes, preserving budget for the central directory.
// Anything structurally surprising falls back to a plain ZIP.
async function zipContainerKind(read, fileSize, remaining) {
  let tail = Buffer.alloc(0), end = -1, base = fileSize
  for (const size of [22, 1024, ZIP_TAIL_MAX]) {
    const length = Math.min(size, fileSize, tail.length + remaining())
    const added = length - tail.length
    if (added <= 0) break
    const from = fileSize - length
    const prefix = await read(from, added)
    if (prefix.length !== added) return null
    const buffer = Buffer.concat([prefix, tail])
    tail = buffer; base = from
    let index = -1
    for (let i = buffer.length - 22; i >= 0; i--) {
      if (buffer.readUInt32LE(i) === ZIP_EOCD && i + 22 + buffer.readUInt16LE(i + 20) === buffer.length) { index = i; break }
    }
    if (index >= 0) { end = index; break }
    if (from === 0) break
  }
  if (end < 0) return null
  const eocdAt = base + end
  if (tail.readUInt16LE(end + 4) !== 0 || tail.readUInt16LE(end + 6) !== 0 ||
      tail.readUInt16LE(end + 8) !== tail.readUInt16LE(end + 10)) return null
  let cdSize = tail.readUInt32LE(end + 12)
  let cdOffset = tail.readUInt32LE(end + 16)
  let entryCount = tail.readUInt16LE(end + 10), directoryEnd = eocdAt
  // ZIP64 sentinels: fall back to the ZIP64 EOCD record via its locator (needed for .msix/.appx).
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    // The locator is 20 bytes and sits immediately before the EOCD; when the tail window was
    // small it may lie outside it, so read it directly at its absolute position.
    const locator = end >= 20
      ? tail.subarray(end - 20, end)
      : (eocdAt >= 20 ? await read(eocdAt - 20, 20) : Buffer.alloc(0))
    if (locator.length < 20 || locator.readUInt32LE(0) !== ZIP64_LOCATOR ||
        locator.readUInt32LE(4) !== 0 || locator.readUInt32LE(16) !== 1) return null
    const zip64Offset = Number(locator.readBigUInt64LE(8))
    if (!Number.isSafeInteger(zip64Offset) || zip64Offset < 0 || zip64Offset + 56 > eocdAt - 20) return null
    const record = await read(zip64Offset, 56)
    if (record.length < 56 || record.readUInt32LE(0) !== ZIP64_EOCD ||
        record.readUInt32LE(16) !== 0 || record.readUInt32LE(20) !== 0 ||
        record.readBigUInt64LE(24) !== record.readBigUInt64LE(32)) return null
    const recordSize = Number(record.readBigUInt64LE(4))
    if (!Number.isSafeInteger(recordSize) || recordSize < 44 || zip64Offset + 12 + recordSize > eocdAt - 20) return null
    cdSize = Number(record.readBigUInt64LE(40))
    cdOffset = Number(record.readBigUInt64LE(48))
    entryCount = Number(record.readBigUInt64LE(32))
    directoryEnd = zip64Offset
  }
  if (!Number.isSafeInteger(cdOffset) || cdOffset < 0 || !Number.isSafeInteger(cdSize) || cdSize <= 0 ||
      !Number.isSafeInteger(entryCount) || entryCount <= 0 || cdOffset + cdSize > directoryEnd) return null
  const limit = Math.min(cdSize, 1 << 20)
  let directory
  if (cdOffset >= base && cdOffset + limit <= base + tail.length) {
    directory = tail.subarray(cdOffset - base, cdOffset - base + limit)
  } else {
    directory = await read(cdOffset, limit)
  }
  if (!directory?.length) return null
  const names = []
  for (let i = 0; i + 46 <= directory.length && names.length < Math.min(entryCount, 4096);) {
    if (directory.readUInt32LE(i) !== ZIP_CENTRAL) return null
    const nameLength = directory.readUInt16LE(i + 28)
    const extra = directory.readUInt16LE(i + 30)
    const comment = directory.readUInt16LE(i + 32)
    const entrySize = 46 + nameLength + extra + comment
    if (!nameLength || i + entrySize > cdSize) return null
    if (i + entrySize > directory.length) break
    const localOffset = directory.readUInt32LE(i + 42)
    if (localOffset !== 0xffffffff && localOffset >= cdOffset) return null
    names.push(directory.toString('utf8', i + 46, i + 46 + nameLength))
    i += entrySize
  }
  if (directory.length === cdSize && entryCount <= 4096 && names.length !== entryCount) return null
  for (const rule of ZIP_ENTRY_RULES) {
    if (names.some(rule.test)) return { kind: rule.kind, label: rule.label, evidence: rule.evidence }
  }
  return null
}

// OLE2 / Compound File Binary (D0CF11E0A1B11AE1). The real type lives in the directory
// stream names. Sector geometry differs by version: sectorShift 9 => 512-byte sectors with
// a 512-byte header; sectorShift 12 (v4) => 4096-byte sectors and the header itself occupies
// a full 4096 bytes, so sector N is at 4096 + N*4096, never 512 + N*512. Getting this wrong
// mis-aligns roughly 47/260 Adobe-family MSI packages, so it is handled explicitly.
// The directory is read straight from where the header points, and the FAT is consulted only
// lazily to follow the directory chain. Reading the whole FAT up front (the earlier approach)
// spent the entire read budget inside the FAT of a v4 package before it ever reached the
// directory, so large .msi files fell back to `unknown`; the same eager read also stopped at
// 64 FAT sectors, which starved directories whose chain lives further out. A single directory
// sector plus the one FAT sector that holds its chain entry is enough to type an MSI.
// MSI table stream names are stored encoded in the directory, so the caller must not look for
// plain names such as "!_StringData"; it is given the decoded table names instead (see
// decodeMsiName) and combines them with the summary stream.
async function ole2StreamNames(read) {
  const header = await read(0, 512)
  if (header.length < 512 || header.toString('hex', 0, 8) !== OLE2_MAGIC) return null
  const sectorShift = header.readUInt16LE(30)
  const major = header.readUInt16LE(26)
  if (!((major === 3 && sectorShift === 9) || (major === 4 && sectorShift === 12)) ||
      header.readUInt16LE(28) !== 0xfffe || header.readUInt16LE(32) !== 6 ||
      (major === 3 && header.readUInt32LE(40) !== 0)) return null
  const sectorSize = 1 << sectorShift
  const headerSize = sectorSize
  const sectorOffset = index => headerSize + index * sectorSize
  const firstDirectorySector = header.readUInt32LE(48) >>> 0
  // A v4 header carries the directory length; a v3 header leaves it zero and the chain is
  // walked to its end-of-chain marker.
  const directorySectorCount = sectorShift >= 12 ? header.readUInt32LE(40) >>> 0 : 0
  // The physical location of each FAT sector: the first 109 come from the header DIFAT, any
  // further ones from the DIFAT chain (header DIFAT[0] at offset 68). A fragmented package can
  // place a directory sector whose chain entry lives in a FAT sector past the header, so the
  // chain is walked lazily and only when such an entry is actually needed.
  const totalFatSectors = header.readUInt32LE(44) >>> 0
  const fatLocations = []
  for (let i = 0; i < Math.min(totalFatSectors, 109); i++) fatLocations.push(header.readUInt32LE(76 + i * 4) >>> 0)
  let difatSector = header.readUInt32LE(68) >>> 0
  let difatSteps = 0
  const fatLocationAt = async index => {
    while (fatLocations.length <= index && fatLocations.length < totalFatSectors &&
           difatSector < 0xfffffffa && difatSteps++ < 4096) {
      const buffer = await read(sectorOffset(difatSector), sectorSize)
      if (buffer.length < sectorSize) break
      const perDifat = sectorSize / 4 - 1
      for (let i = 0; i < perDifat && fatLocations.length < totalFatSectors; i++) {
        fatLocations.push(buffer.readUInt32LE(i * 4) >>> 0)
      }
      difatSector = buffer.readUInt32LE(sectorSize - 4) >>> 0
    }
    return fatLocations[index]
  }
  const fatCache = new Map()
  const fatEntry = async sector => {
    const perSector = sectorSize / 4
    const fatSectorIndex = Math.floor(sector / perSector)
    const physical = await fatLocationAt(fatSectorIndex)
    if (physical === undefined || physical >= 0xfffffffa) return undefined
    let buffer = fatCache.get(fatSectorIndex)
    if (!buffer) {
      buffer = await read(sectorOffset(physical), sectorSize)
      if (buffer.length < sectorSize) return undefined
      fatCache.set(fatSectorIndex, buffer)
    }
    return buffer.readUInt32LE((sector % perSector) * 4) >>> 0
  }
  const names = new Set()
  const tables = new Set()
  const visited = new Set()
  // Bound the walk so a hostile chain cannot scan the whole file. The declared v4 directory
  // length bounds it exactly; otherwise a generous step cap applies to a v3 chain.
  const stepLimit = directorySectorCount > 0 ? Math.min(directorySectorCount, 512) : 512
  let sector = firstDirectorySector
  let steps = 0
  while (sector < 0xfffffffa && steps < stepLimit && !visited.has(sector)) {
    visited.add(sector); steps++
    const buffer = await read(sectorOffset(sector), sectorSize)
    if (buffer.length < sectorSize) break
    for (let offset = 0; offset + 128 <= buffer.length; offset += 128) {
      const type = buffer.readUInt8(offset + 66)
      if (type !== 2) continue
      const nameLength = buffer.readUInt16LE(offset + 64)
      if (nameLength < 2 || nameLength > 64 || nameLength % 2 !== 0 || buffer.readUInt16LE(offset + nameLength - 2) !== 0) continue
      const name = buffer.toString('utf16le', offset, offset + Math.min(nameLength - 2, 62))
      if (name) {
        names.add(name)
        const decoded = decodeMsiName(name)
        if (decoded.isTable) tables.add(decoded.name)
      }
    }
    const next = await fatEntry(sector)
    if (next === undefined || next === 0xfffffffe || next === 0xffffffff) break
    sector = next
  }
  return { names, tables }
}

async function readFileSignature(target, { role, expectedStat } = {}) {
  let handle, readBytes = 0
  const unknown = status => ({ status, readBytes, formatKind: null, formatLabel: '尚未核实', evidence: [] })
  if (SKIP_ROLES.has(role) || storageContext(target)) return unknown('skipped')
  try {
    const storage = await inspectStoragePath(target)
    if (!storage.allowed) return unknown(storage.context ? 'skipped' : 'unreadable')
    const before = expectedStat || await fs.lstat(target)
    if (!before.isFile() || before.isSymbolicLink()) return unknown('skipped')
    let parent = path.dirname(target)
    while (true) {
      if ((await fs.lstat(parent)).isSymbolicLink()) return unknown('skipped')
      const next = path.dirname(parent)
      if (next === parent) break
      parent = next
    }
    handle = await fs.open(target, 'r')
    if (!sameFile(before, await handle.stat())) return unknown('changed')
    const read = async (position, length, budget = HEADER_LIMIT) => {
      if (!Number.isSafeInteger(position) || position < 0 || !Number.isSafeInteger(length) || length < 0) return Buffer.alloc(0)
      length = Math.max(0, Math.min(length, before.size - position, budget - readBytes))
      const buffer = Buffer.alloc(length)
      if (!length) return buffer
      const result = await handle.read(buffer, 0, length, position)
      readBytes += result.bytesRead
      return buffer.subarray(0, result.bytesRead)
    }
    const head = await read(0, 128)
    const hex = head.toString('hex'), ascii = head.toString('latin1')
    let kind, label, evidence, programIdentity
    const detected = (k, l, e) => { kind = k; label = l; evidence = e }
    if (hex.startsWith('89504e470d0a1a0a')) detected('media-file', 'PNG 图片', 'PNG 文件签名')
    else if (hex.startsWith('ffd8ff')) detected('media-file', 'JPEG 图片', 'JPEG 文件签名')
    else if (/^GIF8[79]a/.test(ascii)) detected('media-file', 'GIF 图片', 'GIF 文件签名')
    else if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP') detected('media-file', 'WebP 图片', 'RIFF / WEBP 标识')
    else if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WAVE') detected('media-file', 'WAV 音频', 'RIFF / WAVE 标识')
    else if (ascii.slice(4, 8) === 'ftyp') detected('media-file', '音视频或图片媒体容器', 'ISO 媒体容器 ftyp 标识')
    else if (ascii.startsWith('fLaC') || ascii.startsWith('ID3')) detected('media-file', '音频文件', 'FLAC / ID3 标识')
    else if (ascii.startsWith('%PDF-')) detected('document', 'PDF 文档', 'PDF 文件签名')
    else if (ascii.startsWith('SQLite format 3\0')) detected('database', 'SQLite 数据库', 'SQLite 文件签名')
    else if (ascii.startsWith('BLENDER')) detected('design-project', 'Blender 三维工程', 'Blender 工程文件签名')
    else if (ascii.startsWith('GGUF')) detected('ai-model', 'GGUF 模型权重', 'GGUF 文件签名')
    else if (hex.startsWith('377abcaf271c')) detected('archive', '7z 压缩包', '7z 文件签名')
    else if (hex.startsWith('526172211a07')) detected('archive', 'RAR 压缩包', 'RAR 文件签名')
    else if (hex.startsWith('1f8b')) detected('archive', 'GZIP 压缩包', 'GZIP 文件签名')
    else if (hex.startsWith('514649fb') && head.length >= 72 && [2, 3].includes(head.readUInt32BE(4)) &&
      head.readUInt32BE(20) >= 9 && head.readUInt32BE(20) <= 21 && head.readBigUInt64BE(24) > 0n) {
      detected('virtual-disk', 'QCOW2 虚拟机磁盘', 'QCOW 标识、版本、磁盘容量与块大小字段一致')
    }
    else if (hex.startsWith('504b0304') || hex.startsWith('504b0506')) {
      detected('archive', 'ZIP 容器', 'ZIP 文件签名')
      // Read bounded central-directory records only; never extract or execute entries.
      const zip = await zipContainerKind(read, before.size, () => HEADER_LIMIT - readBytes)
      if (zip) detected(zip.kind, zip.label, zip.evidence)
    } else if (hex.startsWith(OLE2_MAGIC)) {
      // Compound File Binary: the directory stream names decide the real type. The directory and
      // its FAT lookups use the (larger, still capped) OLE2 allowance so a package whose directory
      // sits far into the file is not starved by the byte-prefix budget.
      const streams = await ole2StreamNames((position, length) => read(position, length, OLE2_LIMIT))
      if (streams) {
        const { names, tables } = streams
        if (names.has('WordDocument')) detected('document', 'Word 文档（OLE2）', 'OLE2 复合文档签名与 WordDocument 流')
        else if (names.has('Workbook') || names.has('Book')) detected('document', 'Excel 工作簿（OLE2）', 'OLE2 复合文档签名与 Workbook/Book 流')
        else if (names.has('PowerPoint Document')) detected('document', 'PowerPoint 演示文稿（OLE2）', 'OLE2 复合文档签名与 PowerPoint Document 流')
        // A summary stream alone is NOT proof of a Windows Installer package: plain Office
        // documents and Outlook .msg containers store one too. An installation package must also
        // carry the MSI system tables AND at least one table that describes what it installs, so
        // MSI-format databases that cannot install anything (the ICE validation database) stay
        // undetermined instead of being mislabelled as a package.
        else if (names.has('\u0005SummaryInformation')
          && MSI_SYSTEM_TABLES.every(table => tables.has(table))
          && MSI_INSTALL_TABLES.some(table => tables.has(table))) {
          detected('installer', 'Windows Installer 安装包（MSI）', 'OLE2 复合文档签名、摘要信息流与安装包数据表')
        }
      }
      // Jump lists (only DestList) and other shell containers deliberately remain undetermined.
    } else if (ascii.startsWith('MZ') && head.length >= 64) {
      const offset = head.readUInt32LE(60)
      if (offset >= 64 && offset <= before.size - 24) {
        const pe = await read(offset, 24)
        if (pe.length === 24 && pe.toString('latin1', 0, 4) === 'PE\0\0') {
          const dll = Boolean(pe.readUInt16LE(22) & 0x2000)
          detected(dll ? 'program-resource' : 'executable', dll ? 'Windows 本地程序组件（PE DLL）' : 'Windows 可执行程序（PE）', 'MZ、PE 文件头及组件标志')
          programIdentity = await readPeVersionInfo(read, offset, pe, before.size).catch(() => null)
        }
      }
    } else if (hex.startsWith('4c0000000114020000000000c000000000000046')) detected('shortcut', 'Windows 快捷方式', 'Shell Link 文件签名')
    else if (hex.startsWith('28b52ffd')) detected('archive', 'Zstandard 压缩数据', 'Zstandard 文件签名')
    else if (hex.startsWith('7f454c46')) detected('program-resource', 'Linux 可执行文件（ELF）', 'ELF 文件签名')
    else if (ascii.startsWith('regf')) detected('software-config', 'Windows 注册表配置单元', 'regf 格式签名；文件格式不能证明它是正在使用的系统注册表')
    else if (hex.startsWith('00000100')) detected('media-file', '图标文件（ICO）', 'ICO 文件签名')
    else if (hex.startsWith('00010000')) detected('font-file', 'TrueType 字体', 'TrueType 文件签名')
    else if (ascii.startsWith('OTTO')) detected('font-file', 'OpenType 字体', 'OTTO 文件签名')
    else if (hex.startsWith('774f4646')) detected('font-file', 'Web 字体（WOFF）', 'WOFF 文件签名')
    else if (hex.startsWith('1a45dfa3')) detected('media-file', 'Matroska 媒体容器', 'EBML 文件签名')
    // "BM" is only two bytes, and ordinary text such as "BMW is a car maker" starts with it,
    // so the DIB header must also look like a real bitmap.
    else if (hex.startsWith('424d') && isBitmapHeader(head, before.size)) detected('media-file', 'BMP 位图', 'BMP 文件头、DIB 属性与像素数据边界')
    else if (hex.startsWith('49492a00') || hex.startsWith('4d4d002a')) detected('media-file', 'TIFF 图像', 'TIFF 文件签名')
    else if (hex.startsWith('38425053')) detected('design-project', 'Photoshop 工程', 'PSD 文件签名')
    else if (hex.startsWith('4d534346')) detected('archive', 'Cabinet 压缩包', 'CAB 文件签名')
    if (!sameFile(before, await handle.stat()) || !sameFile(before, await fs.lstat(target))) return unknown('changed')
    return kind ? { status: 'verified', formatKind: kind, formatLabel: label, evidence: [evidence], readBytes,
      ...(programIdentity ? { programIdentity } : {}) } : unknown('unknown')
  } catch { return unknown('unreadable') }
  finally { await handle?.close().catch(() => {}) }
}

module.exports = { readFileSignature, HEADER_LIMIT }
