const fs = require('node:fs/promises')
const path = require('node:path')
const { inspectPlainPath, sameIdentity, statTimeMs, createIgnoredMatcher } = require('./file-operation-guard')
const { localReviewReason } = require('./cleanup-semantic-guard')

const cacheIds = /^(?:(?:edge|chrome)\.(?:web|code|gpu|media|gr-shader|dawn-shader|component-crx)-cache|windows\.directx-shader-cache|nvidia\.(?:dx|gl)-cache|amd\.(?:dx|dx9|dxc|vulkan|opengl)-cache|(?:npm|electron|electron-builder|yarn|uv|nuget)\.download-cache|pnpm\.metadata-cache|vscode\.cached-data|(?:jetbrains|android-studio)\.ide-cache|douyin\.(?:web|code|gpu|ttnet)-cache|jianying\.(?:effect|downloader)-cache|baidu-netdisk\.update-cache|netease\.music\.(?:song|update)-cache|office\.wef-cache|wps\.office-cache|adobe\.media-cache|bilibili\.(?:web|code|gpu)-cache|(?:dingtalk|feishu)\.(?:web|code)-cache)$/
const wholeCacheRule = rule => rule.cleanupOperation === 'delete-children' && cacheIds.test(rule.ruleId)
const key = value => path.resolve(value).toLowerCase()

function snapshot(target, stat, directory) {
  return { path: target, device: String(stat.dev), index: String(stat.ino), modifiedNs: String(stat.mtimeNs),
    changedNs: String(stat.ctimeNs), bytes: Number(stat.size), directory }
}

async function inspectDirectory(root, items, exclusions, shouldContinue) {
  const original = await inspectPlainPath(root, exclusions)
  const current = await fs.lstat(root, { bigint: true })
  if (!current.isDirectory() || !sameIdentity(current, original.fileIdentity) || key(original.target) !== key(root)) return null
  const ignored = createIgnoredMatcher(exclusions)
  const expected = new Map(items.map(item => [key(item.path), item]))
  if (expected.size !== items.length) return null
  const members = [], directories = [snapshot(root, current, true)]
  for (const directory of directories) {
    if (!shouldContinue()) return null
    const entries = await fs.readdir(directory.path, { withFileTypes: true })
    for (let offset = 0; offset < entries.length; offset += 32) {
      if (!shouldContinue()) return null
      const rows = await Promise.all(entries.slice(offset, offset + 32).map(async entry => {
        const target = path.join(directory.path, entry.name)
        if (ignored(target) || !entry.isDirectory() && !entry.isFile()) return null
        const stat = await fs.lstat(target, { bigint: true })
        if (stat.isDirectory() && entry.isDirectory()) return snapshot(target, stat, true)
        const item = expected.get(key(target))
        if (!stat.isFile() || !entry.isFile() || !item || !sameIdentity(stat, item.fileIdentity) ||
            Number(stat.size) !== item.bytes || Math.abs(statTimeMs(stat) - item.mtimeMs) > 0.001 ||
            item.mtimeNs && String(stat.mtimeNs) !== item.mtimeNs || item.ctimeNs && String(stat.ctimeNs) !== item.ctimeNs ||
            item.ruleMinAgeHours > 0 && Date.now() - statTimeMs(stat) < item.ruleMinAgeHours * 3600000) return null
        expected.delete(key(target))
        return snapshot(target, stat, false)
      }))
      if (rows.some(row => !row)) return null
      for (const row of rows) {
        members.push(row)
        if (row.directory) directories.push(row)
      }
    }
  }
  return expected.size ? null : { ...directories[0], members }
}

async function recycleCacheDirectories(items, { allowCaution, exclusions, shouldContinue, recycleDirectory, runningProcessNames }) {
  const grouped = new Map()
  for (const item of items) {
    if (!wholeCacheRule(item) || !path.isAbsolute(item.ruleRoot || '') || item.itemKind !== 'file' || !item.fileIdentity || !Number.isFinite(item.mtimeMs) ||
        item.type !== 'cache' || item.risk !== 'safe' && !(allowCaution && item.risk === 'caution') || localReviewReason(item) ||
        item.requiresServicesStopped || item.requiresSoftwareClosed && (!runningProcessNames ||
          item.processNames?.some(name => runningProcessNames.has(name.toLowerCase())))) continue
    const root = key(item.ruleRoot)
    if (!grouped.has(root)) grouped.set(root, [])
    grouped.get(root).push(item)
  }
  const moved = []
  for (const group of grouped.values()) {
    if (!shouldContinue()) break
    if (group.length < 32) continue
    const root = group[0].ruleRoot
    let candidate
    try { candidate = await inspectDirectory(root, group, exclusions, shouldContinue) } catch { continue }
    if (!candidate || !shouldContinue()) continue
    // The native callback rechecks the same directory and every member just before recycling.
    let outcome
    try { outcome = await recycleDirectory(candidate) } catch { break }
    if (outcome !== 'recycled') continue
    moved.push({ path: root, count: group.length, bytes: group.reduce((sum, item) => sum + item.bytes, 0) })
  }
  return moved
}

module.exports = { recycleCacheDirectories, wholeCacheRule }
