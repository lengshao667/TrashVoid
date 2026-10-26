const fs = require('node:fs/promises')
const path = require('node:path')

// Test harness only: real index/store and public IPC, but no enumeration outside
// explicitly supplied fixture roots. Ancestors expose just the route to samples.
function isolateUnifiedIndex(source, roots, excluded = [], beforeFinish = async () => {}) {
  if (!path.isAbsolute(source) || !roots.length || roots.some(root => !path.isAbsolute(root) || path.parse(root).root === root)) throw Error('Explicit non-volume fixture roots required')
  roots = roots.map(root => path.resolve(root))
  excluded = excluded.map(root => path.resolve(root))
  const { inside } = require(path.join(source, 'electron/unified-index-store.js'))
  const allowed = target => !excluded.some(root => inside(target, root)) && roots.some(root => inside(target, root) || inside(root, target))
  const assertAllowed = target => { if (!allowed(target)) throw Object.assign(Error('Outside isolated fixture scope'), { code: 'EACCES' }) }
  const io = {
    ...fs,
    async lstat(target, options) { assertAllowed(target); return fs.lstat(target, options) },
    async opendir(target) {
      assertAllowed(target)
      if (roots.some(root => inside(target, root))) {
        const stream = await fs.opendir(target)
        return { async *[Symbol.asyncIterator]() { for await (const entry of stream) if (allowed(path.join(target, entry.name))) yield entry } }
      }
      const names = [...new Set(roots.filter(root => inside(root, target)).map(root => path.relative(target, root).split(path.sep)[0]))]
      return { async *[Symbol.asyncIterator]() { for (const name of names) {
        const stat = await fs.lstat(path.join(target, name))
        yield { name, isFile: () => stat.isFile(), isDirectory: () => stat.isDirectory(), isSymbolicLink: () => stat.isSymbolicLink() }
      } } }
    }
  }
  const module = require(path.join(source, 'electron/unified-index.js')), create = module.createUnifiedIndex
  const trace = { scans: [], requests: [], enumerations: [], scopeViolations: [] }
  const scan = async (root, filename, config) => {
    assertAllowed(root)
    trace.scans.push(root)
    trace.requests.push({ root, scopes: config.scopes || null })
    const build = config.scopes == null ? require(path.join(source, 'electron/unified-index-scan.js')).buildIndex : require(path.join(source, 'electron/scoped-index-scan.js')).buildScopedIndex
    const state = await build(root, filename, {
      scopes: config.scopes,
      io: { ...io, async opendir(target) {
        if (config.scopes && !config.scopes.some(scope => inside(target, scope))) {
          trace.scopeViolations.push(target)
          throw Error('Enumeration escaped explicitly selected scopes')
        }
        trace.enumerations.push(target)
        return io.opendir(target)
      } }, probe: async target => ({ allowed: allowed(target), code: 'EACCES' }),
      signal: { get aborted() { return Boolean(Atomics.load(new Int32Array(config.cancellation), 0)) } },
      onProgress: config.onProgress
    })
    await beforeFinish(config)
    return state
  }
  // Preserve the production scoped wrapper, which supplies its approved scopes;
  // replace its physical reader, not the wrapper with an unscoped test scanner.
  module.workerScan = scan
  module.createUnifiedIndex = options => create({ ...options, changeJournal: null, syncInterval: 0, scan: options.scan || scan })
  return trace
}
module.exports = { isolateUnifiedIndex }
