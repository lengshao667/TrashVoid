const fs = require('node:fs/promises')
const path = require('node:path').win32
const { createHash } = require('node:crypto')
const { noLinks, inside, normalize } = require('./uninstall-residue-policy')
const { inspectStoragePath } = require('./file-storage-state')
const { ownerInstalled } = require('./historical-leftovers')
const { software } = require('./file-knowledge')

const sources = new Set(['uninstall', 'startup', 'app-path', 'service'])
const protectedPart = /\\(?:windows|windowsapps|common files|\$recycle\.bin|system volume information|recovery)(?:\\|$)/i
const validName = (value, limit = 260) => typeof value === 'string' && value.length <= limit && !/[\0-\x1f\x7f]/u.test(value)

async function classifyRegistryClues(snapshot, { registered, tracked = [], exclusions = [], signal,
  storageProbe = inspectStoragePath, filesystem = fs, catalogue = software, limit = 120 } = {}) {
  if (!Array.isArray(snapshot?.rows) || !Array.isArray(registered)) throw Error('Windows 应用登记未完整读取，无法安全判断。')
  const fixed = new Set((snapshot.fixedDrives || []).map(normalize))
  const items = [], seen = new Set(), missingByTarget = new Map()
  const known = [...catalogue].sort((a,b) => b[0].length - a[0].length)
  let partial = snapshot.partial === true
  for (const row of snapshot.rows) {
    signal?.throwIfAborted()
    if (items.length >= limit) { partial = true; break }
    if (!sources.has(row?.source) || !validName(row.target, 768) || !validName(row.name) || !validName(row.key, 520)) continue
    if (!/^[a-z]:\\[^"<>&|?*%:]+\.exe$/i.test(row.target)) continue
    const target = path.normalize(row.target)
    if (!target || protectedPart.test(target) || !fixed.has(normalize(path.parse(target).root)) ||
      exclusions.some(exclusion => inside(target, exclusion.path))) continue
    const key = row.key.toLowerCase()
    const exactUninstallRow = app => row.source === 'uninstall' && String(app.registryKey || '').toLowerCase() === key
    const owners = registered.filter(app => !exactUninstallRow(app))
    if (owners.some(app => app.location && inside(target, app.location))) continue
    const prior = tracked.find(entry => entry?.record?.location && inside(target, entry.record.location) && !protectedPart.test(entry.record.location))
    const knownPath = '\\' + normalize(path.dirname(target)) + '\\'
    const alias = known.find(([token]) => knownPath.includes('\\' + token.toLowerCase() + '\\'))
    const owner = prior?.record?.name || alias?.[1]
    if (!validName(owner) || !owner || ownerInstalled(owner, owners, catalogue)) continue
    const identity = [row.source, key, row.name.toLowerCase(), normalize(target)].join('\0')
    if (seen.has(identity)) continue
    seen.add(identity)
    const cacheKey = normalize(target)
    if (!missingByTarget.has(cacheKey)) {
      let missing = false
      try {
        if (await noLinks(target, { filesystem, storageProbe, allowMissing: true })) {
          try { await filesystem.lstat(target) } catch (e) { missing = e?.code === 'ENOENT' }
        }
      } catch {}
      missingByTarget.set(cacheKey, missing)
    }
    if (!missingByTarget.get(cacheKey)) continue
    items.push({ id: createHash('sha256').update(identity).digest('hex').slice(0,24), source: row.source,
      name: row.name || path.basename(target), key: row.key, target, owner,
      evidence: prior ? '目标位于 TV 记录的旧安装目录，且程序文件未找到。' : '目标路径符合已知软件目录，未找到程序文件或对应在用安装。', selectable: false })
  }
  items.sort((a,b) => a.owner.localeCompare(b.owner,'zh-CN') || a.source.localeCompare(b.source))
  return { items, partial, checked: snapshot.rows.length }
}
module.exports = { classifyRegistryClues }
