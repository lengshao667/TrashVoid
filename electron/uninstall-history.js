const { createRecoveryStore } = require('./residue-recovery-store')
const { inside, validRegistrySnapshot } = require('./uninstall-residue-policy')
const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const text = (value, limit = 8192) => typeof value === 'string' && value.length <= limit && !/[\0\r\n]/.test(value)

function validHistoryRecord(value) {
  const record = value?.record, baseline = value?.baseline, tree = baseline?.tree
  if (value?.version !== 1 || !ID.test(value.id || '') || !Number.isFinite(value.removedAt) || value.removedAt <= 0 || typeof value.restartRequired !== 'boolean') return false
  if (!record || !text(record.name, 300) || !record.name || !text(record.registryKey) || !text(record.location)) return false
  if (!baseline || !tree || !Array.isArray(tree.files) || typeof tree.partial !== 'boolean') return false
  if (baseline.blocked != null && !text(baseline.blocked)) return false
  if (tree.rootStamp != null && (!Array.isArray(tree.rootStamp) || tree.rootStamp.length !== 3 || !tree.rootStamp.every(part => text(part, 128)))) return false
  if (!tree.files.every(file => text(file.path) && inside(file.path, record.location) && Number.isSafeInteger(file.bytes) && file.bytes >= 0 && Number.isInteger(file.links) && file.links >= 1 &&
    Array.isArray(file.stamp) && file.stamp.length === 6 && file.stamp.every(part => text(part, 128)))) return false
  if (new Set(tree.files.map(file => file.path)).size !== tree.files.length) return false
  return Array.isArray(baseline.registry) && baseline.registry.length <= 4000 && baseline.registry.every(validRegistrySnapshot) &&
    Array.isArray(baseline.warnings) && baseline.warnings.length <= 50 && baseline.warnings.every(warning => text(warning))
}

function publicHistory(record) {
  return { id: record.id, name: record.record.name, path: record.record.location, publisher: record.record.publisher,
    removedAt: record.removedAt, restartRequired: record.restartRequired, recorded: !record.baseline.blocked,
    note: record.baseline.blocked || 'TV 保存了卸载前的文件记录；检查时会重新核对，不会直接删除。' }
}

function createUninstallHistoryStore(options) {
  const store = createRecoveryStore({ ...options, validateRecord: validHistoryRecord })
  async function remember(job) {
    const record = Object.fromEntries(['name', 'registryKey', 'location', 'publisher', 'version', 'source', 'executablePath', 'iconPath', 'systemComponent', 'nonRemovable'].filter(key => job.record[key] != null).map(key => [key, job.record[key]]))
    const baseline = job.baseline || { blocked: '未保存卸载前记录，本次只供查看。', tree: { files: [], partial: true }, registry: [], warnings: [] }
    const value = { version: 1, id: job.id, record, baseline: { ...baseline, tree: baseline.tree || { files: [], partial: true }, registry: (baseline.registry || []).filter(validRegistrySnapshot), warnings: baseline.warnings || [] },
      removedAt: Date.now(), restartRequired: job.restartRequired === true }
    await store.save(value)
    return value.id
  }
  async function list() {
    const result = await store.list()
    result.records.sort((a, b) => b.removedAt - a.removedAt)
    return { records: result.records, warnings: result.warnings.map(() => '有一份卸载记录无法读取，已保留原文件；未据此开放清理。') }
  }
  return { remember, list, read: store.read, publicHistory }
}
module.exports = { createUninstallHistoryStore, validHistoryRecord, publicHistory }
