const fs = require('node:fs/promises')
const { createGunzip, constants } = require('node:zlib')
const path = require('node:path')
const { storageFileContext } = require('./storage-file-context')
const { safeMetadataPath } = require('./identity-metadata')
const same = (a, b) => ['size', 'mtimeMs', 'ctimeMs', 'ino', 'dev'].every(key => a[key] === b[key])

async function boundedConfig(filename) {
  if (!await safeMetadataPath(filename)) return ''
  const before = await fs.lstat(filename)
  if (!before.isFile() || before.isSymbolicLink() || before.size > 16384) return ''
  const handle = await fs.open(filename, 'r')
  try {
    if (!same(before, await handle.stat())) return ''
    const buffer = Buffer.alloc(before.size)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    if (!same(before, await handle.stat()) || !same(before, await fs.lstat(filename))) return ''
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally { await handle.close() }
}

async function gzipPrefix(filename) {
  if (!await safeMetadataPath(filename)) return null
  const before = await fs.lstat(filename)
  if (!before.isFile() || before.isSymbolicLink()) return null
  const handle = await fs.open(filename, 'r')
  try {
    if (!same(before, await handle.stat())) return null
    const compressed = Buffer.alloc(Math.min(before.size, 65536))
    const { bytesRead } = await handle.read(compressed, 0, compressed.length, 0)
    const buffer = await new Promise(resolve => {
      const decoder = createGunzip({ finishFlush: constants.Z_SYNC_FLUSH })
      const chunks = []; let length = 0, done = false
      const finish = () => {
        if (done) return
        done = true; decoder.destroy()
        resolve(Buffer.concat(chunks, length))
      }
      decoder.on('error', finish); decoder.on('end', finish)
      decoder.on('data', chunk => {
        const keep = chunk.subarray(0, 32768 - length)
        if (keep.length) { chunks.push(keep); length += keep.length }
        if (length >= 32768) finish()
      })
      decoder.end(compressed.subarray(0, bytesRead))
    })
    return same(before, await handle.stat()) && same(before, await fs.lstat(filename)) ? buffer : null
  } finally { await handle.close() }
}

function runtimeManifest(buffer) {
  if (!buffer) return null
  for (let offset = 0, entries = 0; offset + 512 <= buffer.length && entries < 32; entries++) {
    const header = buffer.subarray(offset, offset + 512)
    const name = header.subarray(0, 100).toString('utf8').split('\0')[0]
    if (!name) return null
    const checksum = Number.parseInt(header.subarray(148, 156).toString('ascii').trim(), 8)
    const calculated = [...header].reduce((sum, value, index) => sum + (index >= 148 && index < 156 ? 32 : value), 0)
    if (checksum !== calculated) return null
    const rawSize = header.subarray(124, 136).toString('ascii').replace(/\0/g, '').trim()
    if (!/^[0-7]+$/.test(rawSize)) return null
    const size = Number.parseInt(rawSize, 8)
    const start = offset + 512
    if (/^codex-[a-z0-9-]+-runtime\/runtime\.json$/.test(name) && [0, 48].includes(header[156])) {
      if (size > 16384 || start + size > buffer.length) return null
      try {
        const manifest = JSON.parse(buffer.subarray(start, start + size).toString('utf8'))
        if (![1, 2].includes(manifest.bundleFormatVersion) || !/^v?\d+\.\d+\.\d+/.test(manifest.nodeVersion || '') ||
          !Array.isArray(manifest.bundledPlugins) || !manifest.bundledPlugins.includes('plugins/openai-primary-runtime')) return null
        return { python: /^\d+\.\d+\.\d+/.test(manifest.pythonVersion || '') }
      } catch { return null }
    }
    offset = start + Math.ceil(size / 512) * 512
  }
  return null
}

async function collectStorageEvidence(target, type) {
  if (!['file', 'folder'].includes(type)) return null
  const context = storageFileContext(target, type)
  if (!context) return null
  const stat = await fs.lstat(target).catch(() => null)
  if (!stat || stat.isSymbolicLink() || (type === 'file' ? !stat.isFile() : !stat.isDirectory())) return null
  if (context.avdRoot) {
    const config = await boundedConfig(path.join(context.avdRoot, 'config.ini')).catch(() => '')
    if (!/^image\.sysdir\.1=.*system-images[\\/]android-\d+[\\/]/m.test(config)) return null
    return { ...context.role, what: context.role.what.replace(/^疑似/, ''), source: 'verified-context', confidence: 0.98,
      evidence: ['安卓虚拟设备目录、固定文件名与配套配置的 Android 系统路径相互印证', '仅核对配置结构与文件格式，未读取模拟手机里的用户文件'] }
  }
  if (context.runtimeArchive) {
    const manifest = runtimeManifest(await gzipPrefix(target).catch(() => null))
    if (!manifest) return null
    return { ...context.role, source: 'verified-context', confidence: 0.98,
      what: 'Codex 的工具运行环境安装包，包含 Node.js' + (manifest.python ? '、Python' : '') + ' 和配套工具文件，用来准备运行代码、文档等工具所需的环境。',
      result: context.role.result + '这里只核对了包头和环境清单，未验证整个下载包是否完整。',
      evidence: ['有限 GZIP/TAR 元数据中存在 Codex 环境清单及公开运行组件标识', '压缩读取最多64KB、解压输出最多32KB；不解压安装、不执行包内文件、不核验全部内容'] }
  }
  return null
}

module.exports = { collectStorageEvidence, runtimeManifest, gzipPrefix }
