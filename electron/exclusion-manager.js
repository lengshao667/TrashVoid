const fsp = require('node:fs/promises')
const path = require('node:path')

const EXCLUSION_FILENAME = 'cleanup-exclusions.json'
const MAX_EXCLUSIONS = 500

function exclusionFilePath(userDataPath) {
  return path.join(userDataPath, EXCLUSION_FILENAME)
}

function normalizeTarget(targetPath) {
  return path.win32.normalize(path.resolve(targetPath)).toLowerCase()
}

async function listCleanupExclusions(userDataPath) {
  try {
    const document = JSON.parse(await fsp.readFile(exclusionFilePath(userDataPath), 'utf8'))
    if (document?.version !== 1 || !Array.isArray(document.items)) throw new Error('invalid-format')
    if (document.items.some(item => typeof item?.path !== 'string' || !path.isAbsolute(item.path))) throw new Error('invalid-item')
    return document.items
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw new Error('忽略清单无法读取，为避免误清理已停止本次操作。')
  }
}

async function writeCleanupExclusions(userDataPath, items) {
  await fsp.mkdir(userDataPath, { recursive: true })
  await fsp.writeFile(exclusionFilePath(userDataPath), JSON.stringify({
    version: 1,
    items: items.slice(0, MAX_EXCLUSIONS)
  }, null, 2), 'utf8')
}

async function addCleanupExclusion(userDataPath, targetPath) {
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath)) throw new Error('Invalid exclusion path')
  const items = await listCleanupExclusions(userDataPath)
  const normalized = normalizeTarget(targetPath)
  if (!items.some((item) => normalizeTarget(item.path) === normalized)) {
    items.unshift({ path: path.normalize(targetPath), addedAt: new Date().toISOString() })
    await writeCleanupExclusions(userDataPath, items)
  }
  return items
}

async function removeCleanupExclusion(userDataPath, targetPath) {
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath)) throw new Error('Invalid exclusion path')
  const normalized = normalizeTarget(targetPath)
  const items = (await listCleanupExclusions(userDataPath))
    .filter((item) => normalizeTarget(item.path) !== normalized)
  await writeCleanupExclusions(userDataPath, items)
  return items
}

function applyCleanupExclusions(result, exclusions) {
  return {
    ...result,
    cleanupGroups: result.cleanupGroups.map((group) => ({
      ...group,
      items: filterCleanupItems(group.items, exclusions)
    }))
  }
}

function filterCleanupItems(items, exclusions) {
  const excludedPaths = new Set(exclusions.map((item) => normalizeTarget(item.path)))
  return items.filter((item) => !excludedPaths.has(normalizeTarget(item.path)))
}

module.exports = {
  listCleanupExclusions,
  addCleanupExclusion,
  removeCleanupExclusion,
  applyCleanupExclusions,
  filterCleanupItems
}
