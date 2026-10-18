const path = require('node:path').win32
const { termMeanings, splitTechnicalWords } = require('./local-terms')

const TECHNICAL_WORDS = new Set([
  'baidu', 'netdisk', 'download', 'downloads', 'quark', 'aliyun', 'drive', 'thunder', 'cache', 'shader',
  'precache', 'ushaderprecache', 'graphics', 'd3d', 'gpu', 'legacy', 'launcher', 'runtime', 'installer', 'setup', 'backup',
  'config', 'settings', 'plugin', 'plugins', 'extension', 'update', 'patch', 'crash', 'dump', 'log', 'logs',
  'temp', 'tmp', 'package', 'node', 'dll', 'pak', 'asset', 'assets', 'driver', 'media', 'archive', 'data',
  'model', 'engine', 'cloud', 'browser', 'chromium', 'microsoft', 'chrome', 'edge', 'firefox', 'steam',
  'epic', 'unreal', 'unity', 'hogwarts', 'cisco', 'packet', 'tracer', 'music', 'video', 'photo', 'document', 'documents',
  'cursor', 'cursors', 'fonts', 'wallpaper', 'themes', 'mixmode', 'xshader', 'material', 'startup',
  'scripts', 'pycache', 'nodeitems', 'builtins', 'python', 'resources'
])
const PUBLIC_CONTEXT_WORDS = new Set([
  'mixmode', 'xshader', 'shader', 'startup', 'scripts', 'pycache', 'resources', 'node_modules',
  'site-packages', 'blender', 'jianyingpro', 'capcut', 'steam', 'unreal', 'unity'
])
const EXACT_PUBLIC_NAMES = new Set(['nodeitems_builtins', '.ipynb_checkpoints', '__pycache__', 'node_modules', '.ghcp-appmod'])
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
  // Keep a fixed compound identifier intact; "checkpoints" alone names unrelated products.
  if (type === 'folder' && EXACT_PUBLIC_NAMES.has(stem.toLowerCase())) return [stem.toLowerCase()]
  if (!stem || /[^\x00-\x7f]/.test(stem) || UUID.test(stem) || HASH.test(stem)) return []
  const words = splitWords(stem)
  if (!words.length || words.some(word => PRIVATE_WORDS.has(word))) return []
  const clues = words.filter(word => TECHNICAL_WORDS.has(word))
  const exactStem = stem.toLowerCase().replace(/\.cpython-\d+$/, '')
  if (EXACT_PUBLIC_NAMES.has(exactStem)) clues.push(exactStem)
  return [...new Set(clues)].slice(0, 8)
}

function publicContextClues(target, type) {
  if (type !== 'folder' && type !== 'file') return []
  const normalized = path.normalize(String(target || ''))
  const directory = type === 'folder' ? normalized : path.dirname(normalized)
  const parts = directory.split('\\').filter(Boolean).slice(-5)
  const clues = []
  for (const part of parts) {
    if ([...part].some(char => char.charCodeAt(0) > 127) || UUID.test(part) || HASH.test(part)) continue
    const lowerPart = part.toLowerCase()
    const words = ['mixmode', 'jianyingpro'].includes(lowerPart) ? [lowerPart] : splitWords(part)
    for (const word of words) {
      if (PUBLIC_CONTEXT_WORDS.has(word) && !PRIVATE_WORDS.has(word)) clues.push(word)
    }
  }
  return [...new Set(clues)].slice(0, 8)
}

module.exports = { publicNameClues, publicContextClues, splitWords }
