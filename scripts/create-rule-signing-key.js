const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const projectRoot = path.resolve(__dirname, '..')
const privateDirectory = path.join(projectRoot, '.trashvoid-private')
const privateKeyFile = path.join(privateDirectory, 'rule-signing-private.pem')
const publicKeyFile = path.join(projectRoot, 'electron', 'rule-update-public.pem')

if (fs.existsSync(privateKeyFile) || fs.existsSync(publicKeyFile)) {
  throw new Error('Rule signing keys already exist; refusing to overwrite them.')
}

const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519', {
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' }
})

fs.mkdirSync(privateDirectory, { recursive: true })
fs.writeFileSync(privateKeyFile, privateKey, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
fs.writeFileSync(publicKeyFile, publicKey, { encoding: 'utf8', flag: 'wx' })
console.log(`Private signing key: ${privateKeyFile}`)
console.log(`Packaged public key: ${publicKeyFile}`)
