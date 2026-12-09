const fs = require('node:fs/promises')
const path = require('node:path')
const { applicationRoots } = require('./file-action-policy')
const { assertLocalStoragePath } = require('./file-storage-state')
const { prepareIgnoredExclusions } = require('./file-operation-guard')

// Per-operation metadata, never a lasting "allowed" cache. Keep original roots
// too: resolving a root may add protection, but must not remove existing protection.
async function canonicalActionContext({ apps, exclusions }) {
  const checked = new Map()
  async function expand(root) {
    if (process.platform !== 'win32' || !root.includes('~')) return root
    const key = path.resolve(root).toLowerCase()
    if (!checked.has(key)) checked.set(key, (async () => {
      try {
        await assertLocalStoragePath(root)
        const canonical = await fs.realpath(root)
        await assertLocalStoragePath(canonical)
        return canonical
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return root
        throw error
      }
    })())
    return checked.get(key)
  }
  const normalizedExclusions = Array.isArray(exclusions) ? [...exclusions] : exclusions
  if (Array.isArray(exclusions)) for (const rule of exclusions) {
    const canonical = await expand(rule.path)
    if (canonical !== rule.path) normalizedExclusions.push({ ...rule, path: canonical })
  }
  const normalizedApps = Array.isArray(apps) ? [] : apps
  if (Array.isArray(apps)) for (const app of apps) {
    const roots = []
    for (const root of applicationRoots(app)) roots.push(await expand(root))
    normalizedApps.push({ ...app, canonicalActionRoots: roots })
  }
  return { apps: Array.isArray(normalizedApps) ? Object.freeze(normalizedApps) : normalizedApps, exclusions: Array.isArray(normalizedExclusions) ? prepareIgnoredExclusions(normalizedExclusions) : normalizedExclusions }
}
module.exports = { canonicalActionContext }
