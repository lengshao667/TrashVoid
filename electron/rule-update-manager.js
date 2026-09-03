const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

const {
  compareVersions,
  configureCleanupRuleDocuments,
  loadBundledCleanupRules,
  loadCleanupRules,
  loadCleanupRulesFromDocuments
} = require('./cleanup-rule-engine')

const PACKAGE_ID = 'trashvoid-official-rules'
const PUBLIC_KEY_ID = 'trashvoid-rules-2026-01'
const PUBLIC_KEY_FILE = path.join(__dirname, 'rule-update-public.pem')
const MAX_PACKAGE_BYTES = 2 * 1024 * 1024

let runtimeStatus = {
  source: 'bundled', version: null, ruleCount: 0, createdAt: null,
  previousVersion: null, canRollback: false, error: null, keyId: PUBLIC_KEY_ID
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`
}

function signedPayload(packageObject) {
  return {
    schemaVersion: packageObject.schemaVersion,
    manifest: packageObject.manifest,
    documents: packageObject.documents
  }
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex')
}

function assertVersion(value, field) {
  if (typeof value !== 'string' || compareVersions(value, value) !== 0) {
    throw new Error(`规则包的 ${field} 不是有效版本号。`)
  }
}

function normalizeDocuments(documents) {
  if (!Array.isArray(documents) || documents.length === 0 || documents.length > 16) {
    throw new Error('规则包中的规则文件数量不合法。')
  }
  const names = new Set()
  return documents.map((entry) => {
    const name = entry?.filename
    if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]*\.json$/i.test(name)
      || names.has(name.toLowerCase()) || !entry.document || typeof entry.document !== 'object') {
      throw new Error('规则包包含无效或重复的规则文件。')
    }
    names.add(name.toLowerCase())
    return { filename: name, document: entry.document }
  })
}

function compareRuleSets(currentRules, candidateRules) {
  const currentById = new Map(currentRules.map((rule) => [rule.id, rule]))
  const candidateIds = new Set(candidateRules.map((rule) => rule.id))
  const added = []
  const changed = []
  const removed = currentRules
    .filter((rule) => !candidateIds.has(rule.id))
    .map((rule) => ({ id: rule.id, label: rule.label, revision: rule.revision, risk: rule.risk }))
  let unchangedCount = 0

  for (const candidate of candidateRules) {
    const current = currentById.get(candidate.id)
    if (!current) {
      added.push({ id: candidate.id, label: candidate.label, revision: candidate.revision, risk: candidate.risk })
    } else if (stableStringify(current) === stableStringify(candidate)) {
      unchangedCount += 1
    } else {
      if (candidate.revision <= current.revision) {
        throw new Error(`规则 ${candidate.id} 的内容变了，但 revision 没有递增。`)
      }
      changed.push({
        id: candidate.id,
        label: candidate.label,
        beforeRevision: current.revision,
        afterRevision: candidate.revision,
        beforeRisk: current.risk,
        afterRisk: candidate.risk
      })
    }
  }
  return { added, changed, removed, unchangedCount }
}

function verifyRulePackage(packageObject, options = {}) {
  if (!packageObject || packageObject.schemaVersion !== 1) throw new Error('不支持这个规则包格式。')
  const { manifest, signature } = packageObject
  if (!manifest || manifest.packageId !== PACKAGE_ID) throw new Error('这不是 TrashVoid 官方规则包。')
  for (const field of ['version', 'minAppVersion', 'maxAppVersion']) assertVersion(manifest[field], field)
  if (compareVersions(manifest.minAppVersion, manifest.maxAppVersion) > 0
    || typeof manifest.createdAt !== 'string' || Number.isNaN(Date.parse(manifest.createdAt))) {
    throw new Error('规则包声明的时间或版本范围无效。')
  }
  if (signature?.algorithm !== 'Ed25519' || signature?.keyId !== PUBLIC_KEY_ID
    || typeof signature.value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(signature.value)) {
    throw new Error('规则包签名信息无效。')
  }

  const documents = normalizeDocuments(packageObject.documents)
  if (manifest.contentSha256 !== sha256(Buffer.from(stableStringify(documents)))) {
    throw new Error('规则包内容摘要不一致。')
  }
  const signatureBytes = Buffer.from(signature.value, 'base64')
  const publicKey = options.publicKey || fs.readFileSync(PUBLIC_KEY_FILE, 'utf8')
  if (signatureBytes.length !== 64 || !crypto.verify(
    null,
    Buffer.from(stableStringify(signedPayload(packageObject))),
    publicKey,
    signatureBytes
  )) {
    throw new Error('规则包签名校验失败，文件可能被修改或并非官方发布。')
  }

  const appVersion = options.appVersion || '0.0.0'
  assertVersion(appVersion, 'appVersion')
  if (compareVersions(appVersion, manifest.minAppVersion) < 0
    || compareVersions(appVersion, manifest.maxAppVersion) > 0) {
    throw new Error(`规则包不适用于当前 TrashVoid ${appVersion}。`)
  }
  const rules = loadCleanupRulesFromDocuments(documents, 'signed rule package')
  if (rules.length > 512 || manifest.ruleCount !== rules.length) {
    throw new Error('规则包声明的规则数量与实际内容不一致。')
  }
  const changes = compareRuleSets(options.currentRules || loadCleanupRules(), rules)
  if (options.requireNewerVersion !== false) {
    const currentVersion = options.currentVersion || appVersion
    assertVersion(currentVersion, 'currentVersion')
    if (compareVersions(manifest.version, currentVersion) <= 0) {
      throw new Error(`规则包版本 ${manifest.version} 不高于当前版本 ${currentVersion}。`)
    }
  }
  return { manifest, documents, rules, changes }
}

function inspectRulePackageBuffer(rawInput, options = {}) {
  const raw = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput)
  if (raw.length === 0 || raw.length > MAX_PACKAGE_BYTES) throw new Error('规则包为空或超过 2 MB。')
  let packageObject
  try { packageObject = JSON.parse(raw.toString('utf8')) } catch { throw new Error('规则包不是有效的 JSON 文件。') }
  const verified = verifyRulePackage(packageObject, options)
  return {
    raw,
    ...verified,
    preview: {
      version: verified.manifest.version,
      createdAt: verified.manifest.createdAt,
      ruleCount: verified.rules.length,
      keyId: PUBLIC_KEY_ID,
      changes: verified.changes
    }
  }
}

function getRuleUpdatePaths(userDataPath) {
  const directory = path.join(userDataPath, 'rule-updates')
  return {
    directory,
    active: path.join(directory, 'active.tvrules'),
    previous: path.join(directory, 'previous.tvrules')
  }
}

async function inspectRulePackageFile(filename, options = {}) {
  const stat = await fsp.stat(filename)
  if (!stat.isFile() || stat.size > MAX_PACKAGE_BYTES) {
    throw new Error('请选择不超过 2 MB 的 .tvrules 文件。')
  }
  return inspectRulePackageBuffer(await fsp.readFile(filename), options)
}

async function readOptionalPackage(filename, options = {}) {
  try {
    return inspectRulePackageBuffer(await fsp.readFile(filename), {
      ...options,
      requireNewerVersion: false,
      currentRules: options.currentRules || loadBundledCleanupRules()
    })
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

async function writePackageFile(filename, raw) {
  const temp = `${filename}.${crypto.randomUUID()}.tmp`
  await fsp.writeFile(temp, raw, { flag: 'wx', mode: 0o600 })
  try {
    await fsp.rename(temp, filename)
  } catch (error) {
    if (!['EEXIST', 'EPERM'].includes(error.code)) throw error
    await fsp.copyFile(temp, filename)
    await fsp.unlink(temp)
  }
}

async function removeIfExists(filename) {
  try {
    await fsp.unlink(filename)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

async function initializeRuleUpdates(userDataPath, appVersion, options = {}) {
  const paths = getRuleUpdatePaths(userDataPath)
  const bundledRules = loadBundledCleanupRules()
  configureCleanupRuleDocuments(null)
  let active = null
  let previous = null
  let error = null
  try {
    active = await readOptionalPackage(paths.active, { ...options, appVersion, currentRules: bundledRules })
    if (active) configureCleanupRuleDocuments(active.documents)
  } catch (cause) {
    error = cause.message
  }
  try {
    previous = await readOptionalPackage(paths.previous, { ...options, appVersion, currentRules: bundledRules })
  } catch {
    // An invalid previous package is never offered as a rollback target.
  }
  runtimeStatus = active
    ? {
        source: 'signed-update', version: active.manifest.version, ruleCount: active.rules.length,
        createdAt: active.manifest.createdAt, previousVersion: previous?.manifest.version || null,
        canRollback: true, error: null, keyId: PUBLIC_KEY_ID
      }
    : {
        source: 'bundled', version: appVersion, ruleCount: bundledRules.length,
        createdAt: null, previousVersion: previous?.manifest.version || null,
        canRollback: Boolean(previous), error, keyId: PUBLIC_KEY_ID
      }
  return getRuleUpdateStatus()
}

function getRuleUpdateStatus() {
  return { ...runtimeStatus }
}

async function installRulePackage(userDataPath, raw, appVersion, options = {}) {
  const verified = inspectRulePackageBuffer(raw, {
    ...options,
    appVersion,
    currentRules: loadCleanupRules(),
    currentVersion: runtimeStatus.version || appVersion
  })
  const paths = getRuleUpdatePaths(userDataPath)
  await fsp.mkdir(paths.directory, { recursive: true })
  if (runtimeStatus.source === 'signed-update') {
    await writePackageFile(paths.previous, await fsp.readFile(paths.active))
  } else {
    await removeIfExists(paths.previous)
  }
  await writePackageFile(paths.active, verified.raw)
  configureCleanupRuleDocuments(verified.documents)
  runtimeStatus = {
    source: 'signed-update', version: verified.manifest.version, ruleCount: verified.rules.length,
    createdAt: verified.manifest.createdAt,
    previousVersion: runtimeStatus.source === 'signed-update' ? runtimeStatus.version : null,
    canRollback: true, error: null, keyId: PUBLIC_KEY_ID
  }
  return { status: 'applied', ...getRuleUpdateStatus() }
}

async function rollbackRulePackage(userDataPath, appVersion, options = {}) {
  const paths = getRuleUpdatePaths(userDataPath)
  const bundledRules = loadBundledCleanupRules()
  let activeRaw = null
  try {
    activeRaw = await fsp.readFile(paths.active)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  let previous = null
  try {
    previous = await readOptionalPackage(paths.previous, { ...options, appVersion, currentRules: bundledRules })
  } catch {
    previous = null
  }
  if (!activeRaw && !previous) return { status: 'unavailable', ...getRuleUpdateStatus() }

  if (runtimeStatus.source === 'signed-update' && previous) {
    const active = inspectRulePackageBuffer(activeRaw, {
      ...options, appVersion, currentRules: bundledRules, requireNewerVersion: false
    })
    await writePackageFile(paths.active, previous.raw)
    await writePackageFile(paths.previous, active.raw)
  } else if (runtimeStatus.source === 'signed-update') {
    await writePackageFile(paths.previous, activeRaw)
    await removeIfExists(paths.active)
  } else if (previous) {
    await writePackageFile(paths.active, previous.raw)
    await removeIfExists(paths.previous)
  } else {
    return { status: 'unavailable', ...getRuleUpdateStatus() }
  }

  await initializeRuleUpdates(userDataPath, appVersion, options)
  return { status: 'rolled-back', ...getRuleUpdateStatus() }
}

module.exports = {
  MAX_PACKAGE_BYTES,
  PACKAGE_ID,
  PUBLIC_KEY_ID,
  compareRuleSets,
  getRuleUpdatePaths,
  getRuleUpdateStatus,
  initializeRuleUpdates,
  inspectRulePackageBuffer,
  inspectRulePackageFile,
  installRulePackage,
  rollbackRulePackage,
  signedPayload,
  stableStringify,
  verifyRulePackage
}
