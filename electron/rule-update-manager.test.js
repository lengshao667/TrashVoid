const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { configureCleanupRuleDocuments, loadBundledCleanupRules } = require('./cleanup-rule-engine')
const BUILT_IN_RULE_COUNT = loadBundledCleanupRules().length
const {
  PACKAGE_ID,
  PUBLIC_KEY_ID,
  getRuleUpdateStatus,
  getRuleUpdatePaths,
  initializeRuleUpdates,
  inspectRulePackageBuffer,
  installRulePackage,
  rollbackRulePackage,
  signedPayload,
  stableStringify
} = require('./rule-update-manager')

function loadRuleDocuments() {
  const directory = path.join(__dirname, 'rules')
  return fs.readdirSync(directory)
    .filter((filename) => filename.endsWith('.json'))
    .sort()
    .map((filename) => ({
      filename,
      document: JSON.parse(fs.readFileSync(path.join(directory, filename), 'utf8'))
    }))
}

function createSignedPackage({ privateKey, version = '1.0.0', mutate } = {}) {
  const documents = loadRuleDocuments()
  mutate?.(documents)
  const ruleCount = documents.reduce((sum, entry) => sum + entry.document.rules.length, 0)
  const packageObject = {
    schemaVersion: 1,
    manifest: {
      packageId: PACKAGE_ID,
      version,
      createdAt: '2026-09-04T00:00:00.000Z',
      minAppVersion: '0.1.0',
      maxAppVersion: '0.1.0',
      ruleCount,
      contentSha256: crypto.createHash('sha256').update(stableStringify(documents)).digest('hex')
    },
    documents
  }
  packageObject.signature = {
    algorithm: 'Ed25519',
    keyId: PUBLIC_KEY_ID,
    value: crypto.sign(null, Buffer.from(stableStringify(signedPayload(packageObject))), privateKey).toString('base64')
  }
  return Buffer.from(JSON.stringify(packageObject))
}

function createKeys() {
  return crypto.generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  })
}

test('signed rule package shows changed rules before activation', () => {
  const keys = createKeys()
  const raw = createSignedPackage({
    privateKey: keys.privateKey,
    mutate(documents) {
      const rule = documents[0].document.rules[0]
      rule.revision += 1
      rule.plainSummary = `${rule.plainSummary} 已复核。`
    }
  })
  const inspected = inspectRulePackageBuffer(raw, {
    publicKey: keys.publicKey,
    appVersion: '0.1.0',
    currentVersion: '0.1.0',
    currentRules: loadBundledCleanupRules()
  })
  assert.equal(inspected.preview.ruleCount, BUILT_IN_RULE_COUNT)
  assert.equal(inspected.preview.changes.changed.length, 1)
  assert.equal(inspected.preview.changes.added.length, 0)
  assert.equal(inspected.preview.changes.removed.length, 0)
})

test('tampered rule package signature is rejected', () => {
  const keys = createKeys()
  const packageObject = JSON.parse(createSignedPackage({ privateKey: keys.privateKey }).toString('utf8'))
  packageObject.signature.value = `${packageObject.signature.value[0] === 'A' ? 'B' : 'A'}${packageObject.signature.value.slice(1)}`
  assert.throws(() => inspectRulePackageBuffer(Buffer.from(JSON.stringify(packageObject)), {
    publicKey: keys.publicKey,
    appVersion: '0.1.0',
    currentVersion: '0.1.0'
  }), /签名校验失败/)
})

test('changed rule must increase its revision', () => {
  const keys = createKeys()
  const raw = createSignedPackage({
    privateKey: keys.privateKey,
    mutate(documents) {
      documents[0].document.rules[0].plainSummary += ' 内容变化。'
    }
  })
  assert.throws(() => inspectRulePackageBuffer(raw, {
    publicKey: keys.publicKey,
    appVersion: '0.1.0',
    currentVersion: '0.1.0'
  }), /revision 没有递增/)
})

test('installed rule package can roll back to bundled rules and be restored', async (t) => {
  const userDataPath = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-rule-update-'))
  const keys = createKeys()
  const raw = createSignedPackage({ privateKey: keys.privateKey })
  t.after(async () => {
    configureCleanupRuleDocuments(null)
    await fsp.rm(userDataPath, { recursive: true, force: true })
  })

  await initializeRuleUpdates(userDataPath, '0.1.0', { publicKey: keys.publicKey })
  const installed = await installRulePackage(userDataPath, raw, '0.1.0', { publicKey: keys.publicKey })
  assert.equal(installed.source, 'signed-update')
  assert.equal(getRuleUpdateStatus().version, '1.0.0')

  const bundled = await rollbackRulePackage(userDataPath, '0.1.0', { publicKey: keys.publicKey })
  assert.equal(bundled.source, 'bundled')
  assert.equal(bundled.previousVersion, '1.0.0')

  const restored = await rollbackRulePackage(userDataPath, '0.1.0', { publicKey: keys.publicKey })
  assert.equal(restored.source, 'signed-update')
  assert.equal(restored.version, '1.0.0')
})

test('tampered active package falls back to bundled rules on startup', async (t) => {
  const userDataPath = await fsp.mkdtemp(path.join(os.tmpdir(), 'trashvoid-rule-update-'))
  const keys = createKeys()
  const packageObject = JSON.parse(createSignedPackage({ privateKey: keys.privateKey }).toString('utf8'))
  packageObject.documents[0].document.rules[0].label = '被篡改的规则名称'
  const paths = getRuleUpdatePaths(userDataPath)
  await fsp.mkdir(paths.directory, { recursive: true })
  await fsp.writeFile(paths.active, JSON.stringify(packageObject))
  t.after(async () => {
    configureCleanupRuleDocuments(null)
    await fsp.rm(userDataPath, { recursive: true, force: true })
  })

  const status = await initializeRuleUpdates(userDataPath, '0.1.0', { publicKey: keys.publicKey })
  assert.equal(status.source, 'bundled')
  assert.equal(status.ruleCount, BUILT_IN_RULE_COUNT)
  assert.match(status.error, /摘要不一致|签名校验失败/)
})
