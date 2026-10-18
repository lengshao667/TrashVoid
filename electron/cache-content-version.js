const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const SCAN_CACHE_VERSION = 21
const TEXT_TYPES = new Set(['.js', '.mjs', '.vue', '.css', '.html', '.json', '.ps1', '.pem'])

// Hash the actual shipped logic and renderer, not a manually maintained release number.
// In development src is included; a packaged app instead has its compiled dist files.
function createCacheContentVersion({ root = path.resolve(__dirname, '..'), filesystem = fs } = {}) {
  let pending
  async function calculate() {
    const files = ['package.json']
    async function walk(relative) {
      let entries
      try { entries = await filesystem.readdir(path.join(root, relative), { withFileTypes: true }) }
      catch (error) { if (error.code === 'ENOENT') return; throw error }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) throw new Error('程序内容包含链接，不能复用扫描缓存。')
        const name = path.posix.join(relative, entry.name)
        if (entry.isDirectory()) await walk(name)
        else if (entry.isFile() && TEXT_TYPES.has(path.extname(name)) && !/\.test\.[cm]?js$/u.test(name)) files.push(name)
      }
    }
    for (const directory of ['electron', 'dist', 'src']) await walk(directory)
    const hash = createHash('sha256')
    for (const filename of files.sort()) hash.update(filename + '\0').update(await filesystem.readFile(path.join(root, filename))).update('\0')
    return hash.digest('hex')
  }
  return () => pending ||= calculate().catch(error => { pending = null; throw error })
}

function isCurrentScanCache(payload, { ruleSetVersion, contentVersion }) {
  return payload?.version === SCAN_CACHE_VERSION && typeof ruleSetVersion === 'string' && payload.ruleSetVersion === ruleSetVersion &&
    /^[a-f0-9]{64}$/u.test(contentVersion || '') && payload.contentVersion === contentVersion
}
module.exports = { SCAN_CACHE_VERSION, createCacheContentVersion, isCurrentScanCache }
