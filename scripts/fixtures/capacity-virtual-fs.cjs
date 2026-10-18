const path = require('node:path')
const { setImmediate: yieldTurn } = require('node:timers/promises')

// Metadata-only synthetic tree. No user files are read or created.
function virtualFs({ files = 100000, filesPerDirectory = 10, denied = false, delayMs = 0 } = {}) {
  const root = path.resolve('VIRTUAL_CAPACITY_BENCHMARK')
  const directories = Math.ceil(files / filesPerDirectory)
  const entry = (name, folder) => ({ name, isDirectory: () => folder, isFile: () => !folder, isSymbolicLink: () => false })
  const stat = folder => ({ isDirectory: () => folder, isFile: () => !folder, isSymbolicLink: () => false,
    size: folder ? 0n : 1024n, mtimeMs: 1n, ctimeMs: 1n, dev: 1n, ino: 0n, nlink: 1n })
  const filesystem = {
    async lstat(target) { return stat(target === root || /^d\d+$/.test(path.basename(target))) },
    async opendir(target) {
      if (denied && path.basename(target) === 'd0') throw Object.assign(new Error('fixture permission denied'), { code: 'EACCES' })
      if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs))
      return { async *[Symbol.asyncIterator]() {
        if (target === root) {
          for (let i = 0; i < directories; i++) { if (i % 64 === 0) await yieldTurn(); yield entry('d' + i, true) }
        } else {
          const start = Number(path.basename(target).slice(1)) * filesPerDirectory
          await yieldTurn()
          for (let i = start; i < Math.min(files, start + filesPerDirectory); i++) yield entry('f' + i + '.bin', false)
        }
      } }
    }
  }
  return { root, filesystem }
}
function loadScanner(filename, filesystem) {
  const fs = require('node:fs'), Module = require('node:module')
  const originalPath = path.resolve(__dirname, '../../electron/capacity-scanner.js')
  const compiled = new Module(originalPath, module)
  compiled.filename = originalPath; compiled.paths = module.paths
  const inheritedRequire = compiled.require.bind(compiled)
  compiled.require = name => name === 'node:fs/promises' ? filesystem
    : name === './file-storage-state' ? { inspectStoragePath: async () => ({ allowed: true }) } : inheritedRequire(name)
  compiled._compile(fs.readFileSync(filename || originalPath, 'utf8'), originalPath)
  return compiled.exports
}
module.exports = { virtualFs, loadScanner }
