const fs = require('node:fs/promises')
const path = require('node:path')

const HEADER_LIMIT = 66000
const SKIP_ROLES = new Set(['security-data', 'account-data', 'chat-data', 'cloud-data', 'system-data', 'medical-data'])
function sameFile(a, b) { return a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.ino === b.ino && a.dev === b.dev }

async function readFileSignature(target, { role, expectedStat } = {}) {
  let handle, readBytes = 0
  const unknown = status => ({ status, readBytes, formatKind: null, formatLabel: '尚未核实', evidence: [] })
  if (SKIP_ROLES.has(role)) return unknown('skipped')
  try {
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
    const read = async (position, length) => {
      length = Math.max(0, Math.min(length, before.size - position, HEADER_LIMIT - readBytes))
      const buffer = Buffer.alloc(length)
      if (!length) return buffer
      const result = await handle.read(buffer, 0, length, position)
      readBytes += result.bytesRead
      return buffer.subarray(0, result.bytesRead)
    }
    const head = await read(0, 128)
    const hex = head.toString('hex'), ascii = head.toString('latin1')
    let kind, label, evidence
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
    else if (hex.startsWith('504b0304') || hex.startsWith('504b0506')) {
      detected('archive', 'ZIP 容器', 'ZIP 文件签名')
      // Read bounded central-directory records only; never extract or execute entries.
      const tail = await read(Math.max(0, before.size - 65557), 65557)
      let end = -1
      for (let i = tail.length - 22; i >= 0; i--) {
        if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tail.length) { end = i; break }
      }
      if (end >= 0) {
        const start = tail.readUInt32LE(end + 16) - Math.max(0, before.size - 65557)
        const length = tail.readUInt32LE(end + 12)
        if (start >= 0 && start + length <= end) {
          for (let i = start; i + 46 <= start + length && tail.readUInt32LE(i) === 0x02014b50;) {
            const nameLength = tail.readUInt16LE(i + 28), extra = tail.readUInt16LE(i + 30), comment = tail.readUInt16LE(i + 32)
            if (i + 46 + nameLength + extra + comment > start + length) break
            const name = tail.toString('utf8', i + 46, i + 46 + nameLength)
            if (['word/document.xml', 'xl/workbook.xml', 'ppt/presentation.xml'].includes(name)) detected('document', 'Office 文档（ZIP 容器）', 'ZIP 中央目录与 Office 文档条目')
            i += 46 + nameLength + extra + comment
          }
        }
      }
    } else if (ascii.startsWith('MZ') && head.length >= 64) {
      const offset = head.readUInt32LE(60)
      if (offset >= 64 && offset <= before.size - 24) {
        const pe = await read(offset, 24)
        if (pe.length === 24 && pe.toString('latin1', 0, 4) === 'PE\0\0') {
          const dll = Boolean(pe.readUInt16LE(22) & 0x2000)
          detected(dll ? 'program-resource' : 'executable', dll ? 'Windows 本地程序组件（PE DLL）' : 'Windows 可执行程序（PE）', 'MZ、PE 文件头及组件标志')
        }
      }
    } else if (hex.startsWith('4c0000000114020000000000c000000000000046')) detected('shortcut', 'Windows 快捷方式', 'Shell Link 文件签名')
    if (!sameFile(before, await handle.stat()) || !sameFile(before, await fs.lstat(target))) return unknown('changed')
    return kind ? { status: 'verified', formatKind: kind, formatLabel: label, evidence: [evidence], readBytes } : unknown('unknown')
  } catch { return unknown('unreadable') }
  finally { await handle?.close().catch(() => {}) }
}

module.exports = { readFileSignature, HEADER_LIMIT }
