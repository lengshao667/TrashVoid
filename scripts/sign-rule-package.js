const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const {
  PACKAGE_ID,
  PUBLIC_KEY_ID,
  signedPayload,
  stableStringify
} = require('../electron/rule-update-manager')

const projectRoot = path.resolve(__dirname, '..')
const version = process.argv[2]
const output = process.argv[3] ? path.resolve(process.argv[3]) : null
if (!version || !/^\d+(?:\.\d+)*$/.test(version) || !output) {
  throw new Error('Usage: node scripts/sign-rule-package.js <version> <output.tvrules>')
}

const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'))
const rulesDirectory = path.join(projectRoot, 'electron', 'rules')
const documents = fs.readdirSync(rulesDirectory)
  .filter((filename) => filename.endsWith('.json'))
  .sort()
  .map((filename) => ({
    filename,
    document: JSON.parse(fs.readFileSync(path.join(rulesDirectory, filename), 'utf8'))
  }))
const ruleCount = documents.reduce((sum, entry) => sum + entry.document.rules.length, 0)
const contentSha256 = crypto.createHash('sha256')
  .update(Buffer.from(stableStringify(documents)))
  .digest('hex')
const packageObject = {
  schemaVersion: 1,
  manifest: {
    packageId: PACKAGE_ID,
    version,
    createdAt: new Date().toISOString(),
    minAppVersion: packageJson.version,
    maxAppVersion: packageJson.version,
    ruleCount,
    contentSha256
  },
  documents
}
const privateKeyFile = path.join(projectRoot, '.trashvoid-private', 'rule-signing-private.pem')
const signature = crypto.sign(
  null,
  Buffer.from(stableStringify(signedPayload(packageObject))),
  fs.readFileSync(privateKeyFile, 'utf8')
)
packageObject.signature = {
  algorithm: 'Ed25519',
  keyId: PUBLIC_KEY_ID,
  value: signature.toString('base64')
}

fs.writeFileSync(output, `${JSON.stringify(packageObject, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
console.log(`Signed ${ruleCount} rules to ${output}`)
