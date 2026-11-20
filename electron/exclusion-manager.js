const fsp = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const EXCLUSION_FILENAME = 'cleanup-exclusions.json'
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
    if (document.items.some(item => typeof item?.path !== 'string' || !path.isAbsolute(item.path) || item.path.includes('\u0000'))) throw new Error('invalid-item')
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
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath) || targetPath.includes('\u0000')) throw new Error('这个位置无法加入忽略清单。')
  const normalized = normalizeTarget(targetPath)
  return updateCleanupExclusions(userDataPath, items => {
    if (items.some(item => normalizeTarget(item.path) === normalized)) return items
    return [{ path: path.normalize(targetPath), addedAt: new Date().toISOString() }, ...items]
  })
}

// One write for a whole batch: ignoring forty selected files one at a time
// rewrites the list forty times and can leave it half updated when a write fails.
async function addCleanupExclusions(userDataPath, targetPaths) {
  if (!Array.isArray(targetPaths) || !targetPaths.length) throw new Error('没有选择要忽略的文件。')
  const candidates = targetPaths.map(value => {
    const targetPath = typeof value === 'string' ? value : value?.path
    if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath) || targetPath.includes('\u0000')) throw new Error('这个位置无法加入忽略清单。')
    const groupId = typeof value?.groupId === 'string' ? value.groupId : undefined
    const groupName = typeof value?.groupName === 'string' ? value.groupName : undefined
    return { path: path.normalize(targetPath), ...(groupId && groupName ? { groupId, groupName } : {}) }
  })
  return updateCleanupExclusions(userDataPath, items => {
    const seen = new Set(items.map(item => normalizeTarget(item.path))), added = []
    for (const candidate of candidates) {
      const key = normalizeTarget(candidate.path)
      if (seen.has(key)) continue
      seen.add(key); added.push(candidate)
    }
    if (!added.length) return items
    return [...added.map(candidate => ({ ...candidate, addedAt: new Date().toISOString() })), ...items]
  })
}

async function removeCleanupExclusion(userDataPath, targetPath) {
  if (targetPath && typeof targetPath === 'object' && typeof targetPath.groupId === 'string' && targetPath.groupId) {
    return updateCleanupExclusions(userDataPath, items => {
      const remaining = items.filter(item => item.groupId !== targetPath.groupId)
      return remaining.length === items.length ? items : remaining
    })
  }
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath) || targetPath.includes('\u0000')) throw new Error('这个位置无法加入忽略清单。')
  const normalized = normalizeTarget(targetPath)
  return updateCleanupExclusions(userDataPath, items => {
    const remaining = items.filter(item => normalizeTarget(item.path) !== normalized)
    return remaining.length === items.length ? items : remaining
  })
}

function applyCleanupExclusions(result, exclusions) {
  let excluded
  return {
    ...result,
    cleanupGroups: result.cleanupGroups.map((group) => ({
      ...group,
      items: group.items.filter(item => !(excluded ||= createExclusionMatcher(exclusions))(item.path))
    }))
  }
}

function createExclusionMatcher(exclusions) {
  const excludedPaths = new Set(exclusions.map((item) => normalizeTarget(item.path)))
  return target => {
    let current = normalizeTarget(target)
    while (true) {
      if (excludedPaths.has(current)) return true
      const parent = path.win32.dirname(current)
      if (parent === current) return false
      current = parent
    }
  }
}

function filterCleanupItems(items, exclusions) {
  const excluded = createExclusionMatcher(exclusions)
  return items.filter(item => !excluded(item.path))
}

module.exports = {
  listCleanupExclusions,
  addCleanupExclusion,
  addCleanupExclusions,
  removeCleanupExclusion,
  applyCleanupExclusions,
  createExclusionMatcher,
  filterCleanupItems
}
