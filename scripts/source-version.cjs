const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
function sourceVersion(root = path.resolve(__dirname, '..')) {
  const files = ['package.json', 'vite.config.js', 'scripts/source-version.cjs', 'electron/plain-language-terms.json', 'electron/desktop-security.js']
  function walk(relative) {
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw Error('界面源码包含链接，不能确认构建版本。')
      const filename = path.posix.join(relative, entry.name)
      if (entry.isDirectory()) walk(filename)
      else if (entry.isFile()) files.push(filename)
    }
  }
  walk('src')
  const hash = createHash('sha256')
  for (const filename of files.sort()) hash.update(filename + '\0').update(fs.readFileSync(path.join(root, filename))).update('\0')
  return hash.digest('hex')
}
module.exports = { sourceVersion }
