const path = require('node:path').win32
const { termMeanings, splitTechnicalWords } = require('./local-terms')

const TECHNICAL_WORDS = new Set([
  'baidu', 'netdisk', 'download', 'downloads', 'quark', 'aliyun', 'drive', 'thunder', 'cache', 'shader',
  'precache', 'ushaderprecache', 'graphics', 'd3d', 'gpu', 'legacy', 'launcher', 'runtime', 'installer', 'setup', 'backup',
  'config', 'settings', 'plugin', 'plugins', 'extension', 'update', 'patch', 'crash', 'dump', 'log', 'logs',
  'temp', 'tmp', 'package', 'node', 'dll', 'pak', 'asset', 'assets', 'driver', 'media', 'archive', 'data',
  'model', 'engine', 'cloud', 'browser', 'chromium', 'microsoft', 'chrome', 'edge', 'firefox', 'steam',
  'epic', 'unreal', 'unity', 'hogwarts', 'cisco', 'packet', 'tracer', 'music', 'video', 'photo', 'document', 'documents',
  'cursor', 'cursors', 'fonts', 'wallpaper', 'themes'
])
const PRIVATE_WORDS = new Set(['private', 'secret', 'salary', 'payroll', 'password', 'passwd', 'token', 'apikey', 'phone', 'address', 'resume', 'idcard', 'bank', 'medical', 'confidential'])
const UUID = /^[a-f0-9]{8}-[a-f0-9-]{20,}$/i
const HASH = /^[a-f0-9]{16,}$/i
for (const word of termMeanings.keys()) TECHNICAL_WORDS.add(word)

function splitWords(value) {
  return splitTechnicalWords(value).filter(word => /^[a-z0-9]{3,32}$/.test(word))
}

function publicNameClues(target, type) {
  if (type !== 'folder' && type !== 'file') return []
  const base = path.basename(String(target || ''))
  const stem = type === 'file' ? path.basename(base, path.extname(base)) : base
  if (!stem || /[^\x00-\x7f]/.test(stem) || UUID.test(stem) || HASH.test(stem)) return []
  const words = splitWords(stem)
  if (!words.length || words.some(word => PRIVATE_WORDS.has(word))) return []
  const clues = words.filter(word => TECHNICAL_WORDS.has(word))
  return [...new Set(clues)].slice(0, 8)
}

module.exports = { publicNameClues, splitWords }
