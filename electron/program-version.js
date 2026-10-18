// Read only the PE version resource, not arbitrary strings or executable code.
const FIELDS = new Map([
  ['ProductName', 'productName'], ['CompanyName', 'publisher'],
  ['FileDescription', 'fileDescription'], ['OriginalFilename', 'originalFilename'],
  ['ProductVersion', 'version'], ['FileVersion', 'fileVersion']
])
const align = value => Math.ceil(value / 4) * 4

function identityText(value, limit = 160) {
  if (typeof value !== 'string') return ''
  const text = value.replace(/\0+$/g, '').trim()
  if (!text || text.length > limit || /[\x00-\x1f\x7f<>]|[a-z]:[\\/]|https?:|file:|\\\\|\b(?:password|passwd|api[_ -]?key|access[_ -]?token)\b|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(text)) return ''
  return text.replace(/\s+/g, ' ')
}

function productName(value) {
  const text = identityText(value)
  return /^(?:your[- _]?(?:game|app|product)(?:[- _]?(?:name|title))?|game|application|app|product|electron|nw(?:\.?js)?|unity(?: ?player)?|default|untitled|unknown|my application)$/i.test(text) ? '' : text
}

function parseVersionStrings(buffer) {
  const fields = {}, conflicts = new Set()
  let visited = 0
  function block(start, end, depth, parent) {
    if (depth > 4 || ++visited > 256 || start + 6 > end) return null
    const length = buffer.readUInt16LE(start), valueLength = buffer.readUInt16LE(start + 2), type = buffer.readUInt16LE(start + 4)
    const stop = start + length
    if (length < 8 || stop > end) return null
    let cursor = start + 6
    while (cursor + 2 <= stop && buffer.readUInt16LE(cursor)) cursor += 2
    if (cursor + 2 > stop) return null
    const key = buffer.toString('utf16le', start + 6, cursor)
    if (depth === 0 && key !== 'VS_VERSION_INFO') return null
    const valueAt = align(cursor + 2), bytes = type === 1 ? valueLength * 2 : valueLength
    if (valueAt + bytes > stop) return null
    const field = parent === 'string-table' && type === 1 ? FIELDS.get(key) : null
    if (field) {
      const text = identityText(buffer.toString('utf16le', valueAt, valueAt + bytes))
      if (text && fields[field] && fields[field] !== text) conflicts.add(field)
      else if (text) fields[field] = text
    }
    const childParent = key === 'StringFileInfo' ? 'string-info'
      : parent === 'string-info' && /^[a-f0-9]{8}$/i.test(key) ? 'string-table' : ''
    let next = align(valueAt + bytes)
    while (next + 6 <= stop) {
      const child = block(next, stop, depth + 1, childParent)
      if (!child || child <= next) break
      next = align(child)
    }
    return stop
  }
  if (!block(0, buffer.length, 0, '')) return null
  for (const field of conflicts) delete fields[field]
  const reportedName = fields.productName
  if (/^nw(?:\.?js)?$/i.test(reportedName || '')) fields.engine = 'NW.js'
  else if (/^electron$/i.test(reportedName || '')) fields.engine = 'Electron'
  else if (/^unity(?: ?player)?$/i.test(reportedName || '')) fields.engine = 'Unity'
  fields.productName = productName(reportedName)
  return Object.values(fields).some(Boolean) ? { ...fields, conflictingFields: [...conflicts] } : null
}

async function readPeVersionInfo(read, peOffset, pe, fileSize) {
  const count = pe.readUInt16LE(6), optionalSize = pe.readUInt16LE(20)
  if (!count || count > 96 || optionalSize < 120 || optionalSize > 4096) return null
  const optional = await read(peOffset + 24, optionalSize)
  if (optional.length !== optionalSize) return null
  const magic = optional.readUInt16LE(0)
  const directoryAt = magic === 0x10b ? 96 : magic === 0x20b ? 112 : -1
  if (directoryAt < 0 || directoryAt + 24 > optional.length || optional.readUInt32LE(directoryAt - 4) < 3) return null
  const resourceRva = optional.readUInt32LE(directoryAt + 16), resourceSize = optional.readUInt32LE(directoryAt + 20)
  if (!resourceRva || resourceSize < 16) return null
  const sections = await read(peOffset + 24 + optionalSize, count * 40)
  if (sections.length !== count * 40) return null
  function location(rva, size) {
    for (let i = 0; i < sections.length; i += 40) {
      const base = sections.readUInt32LE(i + 12), rawSize = sections.readUInt32LE(i + 16), raw = sections.readUInt32LE(i + 20)
      const delta = rva - base
      if (delta >= 0 && delta + size <= rawSize && raw + delta + size <= fileSize) return raw + delta
    }
    return -1
  }
  const relativeRead = async (offset, size) => {
    if (offset < 0 || offset + size > resourceSize) return Buffer.alloc(0)
    const at = location(resourceRva + offset, size)
    return at < 0 ? Buffer.alloc(0) : read(at, size)
  }
  const seen = new Set()
  async function directory(offset, depth) {
    if (depth > 2 || seen.has(offset)) return null
    seen.add(offset)
    const head = await relativeRead(offset, 16)
    if (head.length !== 16) return null
    const entries = head.readUInt16LE(12) + head.readUInt16LE(14)
    if (!entries || entries > 128) return null
    const table = await relativeRead(offset + 16, entries * 8)
    if (table.length !== entries * 8) return null
    for (let i = 0; i < table.length; i += 8) {
      const id = table.readUInt32LE(i), address = table.readUInt32LE(i + 4)
      if (depth === 0 && id !== 16) continue // RT_VERSION, never icons or other resources.
      if (address & 0x80000000) {
        const found = await directory(address & 0x7fffffff, depth + 1)
        if (found) return found
      } else if (depth === 2) {
        const data = await relativeRead(address, 16)
        if (data.length !== 16) continue
        const size = data.readUInt32LE(4), at = location(data.readUInt32LE(0), size)
        if (size < 8 || size > 32768 || at < 0) continue
        const buffer = await read(at, size)
        if (buffer.length === size) {
          const found = parseVersionStrings(buffer)
          if (found) return found
        }
      }
    }
    return null
  }
  return directory(0, 0)
}

module.exports = { readPeVersionInfo, parseVersionStrings, identityText, productName }
