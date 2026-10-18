const fsp = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const EXCLUSION_FILENAME = 'cleanup-exclusions.json'
const MAX_EXCLUSIONS = 500
const pendingWrites = new Map()

function exclusionFilePath(userDataPath) {
  return path.join(userDataPath, EXCLUSION_FILENAME)
}

function normalizeTarget(targetPath) {
  return path.win32.normalize(path.resolve(targetPath)).toLowerCase()
}

async function readCleanupExclusions(userDataPath) {
  try {
    const document = JSON.parse(await fsp.readFile(exclusionFilePath(userDataPath), 'utf8'))
    if (document?.version !== 1 || !Array.isArray(document.items)) throw new Error('invalid-format')
    if (document.items.some(item => typeof item?.path !== 'string' || !path.isAbsolute(item.path) || item.path.includes('\0'))) throw new Error('invalid-item')
    return document.items
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw new Error('忽略清单无法读取，为避免误清理已停止本次操作。')
  }
}

const queueKey = userDataPath => normalizeTarget(exclusionFilePath(userDataPath))
async function listCleanupExclusions(userDataPath) {
  await pendingWrites.get(queueKey(userDataPath))?.catch(() => {})
  return readCleanupExclusions(userDataPath)
}

async function writeCleanupExclusions(userDataPath, items) {
  await fsp.mkdir(userDataPath, { recursive: true })
  const stage = path.join(userDataPath, 'cleanup-exclusions-stage-' + randomUUID() + '.tmp')
  try {
    await fsp.writeFile(stage, JSON.stringify({ version: 1, items }, null, 2), { encoding: 'utf8', flag: 'wx' })
    const handle = await fsp.open(stage, 'r+')
    try { await handle.sync() } finally { await handle.close() }
    await fsp.rename(stage, exclusionFilePath(userDataPath))
  } finally { await fsp.unlink(stage).catch(() => {}) }
}

function updateCleanupExclusions(userDataPath, change) {
  const key = queueKey(userDataPath)
  const task = (pendingWrites.get(key) || Promise.resolve()).catch(() => {}).then(async () => {
    const original = await readCleanupExclusions(userDataPath), items = change(original)
    if (items !== original) await writeCleanupExclusions(userDataPath, items)
    return items
  })
  pendingWrites.set(key, task)
  task.finally(() => { if (pendingWrites.get(key) === task) pendingWrites.delete(key) }).catch(() => {})
  return task
}

async function addCleanupExclusion(userDataPath, targetPath) {
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath) || targetPath.includes('\0')) throw new Error('Invalid exclusion path')
  const normalized = normalizeTarget(targetPath)
  return updateCleanupExclusions(userDataPath, items => {
    if (items.some(item => normalizeTarget(item.path) === normalized)) return items
    if (items.length >= MAX_EXCLUSIONS) throw new Error('忽略清单已满（最多 500 项），请先移除不再需要的忽略记录。原记录没有修改。')
    return [{ path: path.normalize(targetPath), addedAt: new Date().toISOString() }, ...items]
  })
}

async function removeCleanupExclusion(userDataPath, targetPath) {
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath) || targetPath.includes('\0')) throw new Error('Invalid exclusion path')
  const normalized = normalizeTarget(targetPath)
  return updateCleanupExclusions(userDataPath, items => {
    const remaining = items.filter(item => normalizeTarget(item.path) !== normalized)
    return remaining.length === items.length ? items : remaining
  })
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
  // Walk path components against a precomputed set: folder exclusion without
  // repeatedly normalizing all 500 roots for every scanned file.
  return items.filter(item => {
    let current = normalizeTarget(item.path)
    while (true) {
      if (excludedPaths.has(current)) return false
      const parent = path.win32.dirname(current)
      if (parent === current) return true
      current = parent
    }
  })
}

module.exports = {
  listCleanupExclusions,
  addCleanupExclusion,
  removeCleanupExclusion,
  applyCleanupExclusions,
  filterCleanupItems
}
