const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { installerEvidence } = require('./deep-installer-evidence')
const { readFileSignature } = require('./file-signature')
const { inspectPlainPath, validateFileSnapshot, hashFileSnapshot, fileIdentity, statTimeMs } = require('./file-operation-guard')
const age = 30 * 86400000
const maxBytes = 2 * 1024 ** 3
const maxRows = 24
const safeRead = async fn => { try { return await fn() } catch { return null } }

async function identify(target) {
  const signature = await readFileSignature(target, { role: 'executable' })
  if (signature.status !== 'verified') return null
  return installerEvidence(target, { formatKind: signature.formatKind, verifiedFormat: signature.formatLabel }, {
    signatureOf: async () => signature
  })
}

async function folder(root, exclusions) {
  const checked = await inspectPlainPath(root, exclusions)
  if (!checked.stat.isDirectory()) throw Error('Downloads folder is not a local directory')
  return checked.target
}

function createOldInstallerCleanup({ downloads, exclusions = async () => [], recycle, identifyInstaller = identify, now = Date.now }) {
  const plans = new WeakMap()
  let scanInFlight = false
  async function scan(owner, drive, { preview = false, signal } = {}) {
    if (scanInFlight) throw Error('Installer scan already running')
    scanInFlight = true
    if (!preview) plans.delete(owner)
    const deadline = preview ? Date.now() + 4000 : Infinity
    try {
      const ignored = await exclusions()
      const root = await safeRead(() => folder(downloads(), ignored))
      if (!root || (drive && path.parse(root).root.replace(/[\\/]+$/, '').toLowerCase() !== String(drive).toLowerCase())) return { rows: [] }
      const dir = await fs.opendir(root)
      const candidates = []
      let truncated = false
      let visited = 0
      for await (const entry of dir) {
        signal?.throwIfAborted()
        if (++visited > 3000 || Date.now() >= deadline) { truncated = true; break }
        if (!entry.isFile() || !/\.(?:exe|msi)$/i.test(entry.name)) continue
        const target = path.join(root, entry.name)
        const checked = await safeRead(async () => {
          await inspectPlainPath(target, ignored)
          return fs.lstat(target, { bigint: true })
        })
        if (!checked?.isFile() || checked.nlink !== 1n || !checked.ino || Number(checked.size) <= 0 || Number(checked.size) > maxBytes || now() - statTimeMs(checked) < age) continue
        candidates.push({ path: target, name: entry.name, bytes: Number(checked.size), mtimeMs: statTimeMs(checked), mtimeNs: String(checked.mtimeNs), ctimeNs: String(checked.ctimeNs), fileIdentity: fileIdentity(checked) })
      }
      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name, 'en'))
      const sizes = new Map()
      for (const item of candidates) sizes.set(item.bytes, (sizes.get(item.bytes) || 0) + 1)
      const rows = [], keepers = new Map()
      let hashBudget = 4 * 1024 ** 3
      truncated ||= candidates.length > maxRows
      for (const item of candidates.slice(0, maxRows)) {
        signal?.throwIfAborted()
        if (Date.now() >= deadline) { truncated = true; break }
        // If the size collides, this read-only preview does not claim we found a single copy.
        if (preview && sizes.get(item.bytes) !== 1) continue
        const evidence = await safeRead(() => identifyInstaller(item.path))
        if (!evidence) continue
        const eligibleToHash = sizes.get(item.bytes) > 1 && item.bytes <= hashBudget
        if (eligibleToHash) hashBudget -= item.bytes
        else if (sizes.get(item.bytes) > 1) truncated = true
        const hashed = eligibleToHash ? await safeRead(() => hashFileSnapshot(item, ignored)) : null
        const hash = hashed?.links === 1 ? hashed.hash : null
        const keeper = hash ? keepers.get(hash) : null
        if (hash && !keeper) keepers.set(hash, item)
        rows.push({ ...item, id: randomUUID(), product: evidence.name, hash, keeper })
      }
      if (preview) return { truncated, rows: rows.map(({ name, bytes }) => ({ name, bytes, kind: 'old-installer', type: path.extname(name).toLowerCase().slice(1) })) }
      const token = randomUUID()
      plans.set(owner, { token, rows, root, expires: now() + 10 * 60000 })
      return { token, truncated, rows: rows.map(({ id, name, bytes, product, keeper }) => ({ id, name, bytes, product, duplicate: Boolean(keeper), keepName: keeper?.name })) }
    } finally { scanInFlight = false }
  }
  async function trash(owner, { token, ids } = {}, recycleForCall = recycle, shouldContinue = () => true) {
    const plan = plans.get(owner)
    if (!plan || token !== plan.token || now() > plan.expires || !Array.isArray(ids) || ids.length > maxRows) throw Error('Installer list expired; scan again')
    const wanted = new Set(ids), selected = plan.rows.filter(row => wanted.has(row.id) && row.keeper)
    if (selected.length !== wanted.size || typeof recycleForCall !== 'function') throw Error('Only confirmed duplicates can be recycled here')
    plans.delete(owner)
    let count = 0, skipped = 0
    for (const item of selected) {
      if (!shouldContinue()) { skipped++; continue }
      try {
        const ignored = await exclusions()
        if (await folder(downloads(), ignored) !== plan.root) throw Error('Downloads folder changed')
        const keeper = await hashFileSnapshot(item.keeper, ignored)
        const copy = await hashFileSnapshot(item, ignored)
        if (keeper.hash !== item.hash || copy.hash !== item.hash || keeper.links !== 1 || copy.links !== 1 ||
          path.dirname(keeper.target) !== plan.root || path.dirname(copy.target) !== plan.root || !shouldContinue()) throw Error('Installer copies changed')
        if ((await validateFileSnapshot(item.keeper, ignored)).links !== 1) throw Error('Keeper changed')
        await recycleForCall(copy.target, copy.fileIdentity)
        count++
      } catch { skipped++ }
    }
    return { count, skipped }
  }
  return { scan, trash, preview: signal => scan(null, undefined, { preview: true, signal }) }
}
module.exports = { createOldInstallerCleanup }
