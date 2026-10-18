const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { reviewCleanupCandidates, partitionCleanupCandidates } = require('./cleanup-semantic-guard')
const { explainFile } = require('./file-explainer')
const { adjustRiskForExplanation } = require('./scanner')

const fileStat = { isFile: () => true, isSymbolicLink: () => false }
const item = (id, path, explanationKind = 'temporary-file', risk = 'safe') => ({
  id, path, name: path.split('\\').at(-1), itemKind: 'file', type: 'cache', risk, explanationKind
})

test('Sensitive document and project semantics are removed from the deletion set', async () => {
  const items = [
    item('tmp', 'C:\\Cache\\safe.tmp'),
    item('doc', 'C:\\Cache\\report.docx', 'document'),
    item('psd', 'C:\\Cache\\design.psd', 'design-project'),
    item('key', 'C:\\Cache\\signing.key')
  ]
  const review = await reviewCleanupCandidates(items, { lstat: async () => fileStat })
  assert.deepEqual(review.allowedIds, ['tmp'])
  assert.deepEqual(review.reviewIds, ['doc', 'psd', 'key'])
  const partition = partitionCleanupCandidates(items, review)
  assert.deepEqual(partition.allowedItems.map(row => row.id), ['tmp'])
  assert.deepEqual(partition.reviewResults.map(row => row.status), ['needs-review', 'needs-review', 'needs-review'])
})

test('Verified cache formats remain allowed even when their extension is normally sensitive', async () => {
  const items = [
    item('thumb', 'C:\\Cache\\thumbcache_32.db', 'thumbnail-cache'),
    item('log', 'C:\\Cache\\app.log', 'log-file'),
    item('cache', 'C:\\Cache\\shader.cache', 'shader-cache')
  ]
  const review = await reviewCleanupCandidates(items, { lstat: async () => fileStat })
  assert.deepEqual(review.allowedIds, ['thumb', 'log', 'cache'])
  assert.deepEqual(review.reviewIds, [])
})

test('Unreadable, linked, non-file and over-limit safe items require review', async () => {
  const items = [
    item('unreadable', 'C:\\Cache\\gone.tmp'),
    item('linked', 'C:\\Cache\\linked.tmp'),
    { ...item('directory', 'C:\\Cache\\folder'), itemKind: 'directory' },
    item('limit', 'C:\\Cache\\late.tmp')
  ]
  const review = await reviewCleanupCandidates(items, {
    maxItems: 3,
    lstat: async target => {
      if (target.endsWith('gone.tmp')) throw new Error('missing')
      if (target.endsWith('linked.tmp')) return { isFile: () => true, isSymbolicLink: () => true }
      return fileStat
    }
  })
  assert.deepEqual(review.allowedIds, [])
  assert.deepEqual(review.reviewIds, ['unreadable', 'linked', 'directory', 'limit'])
})

test('Valid caution cache stays in the existing confirmation flow', async () => {
  const caution = item('caution', 'C:\\Cache\\shader.bin', 'shader-cache', 'caution')
  const review = await reviewCleanupCandidates([caution], { lstat: async () => fileStat })
  assert.deepEqual(review.allowedIds, ['caution'])
  assert.deepEqual(review.reviewIds, [])
})

test('Real cache classification never places sensitive probes in the safe deletion set', async () => {
  const riskyNames = [
    'wallet.dat', 'my.ppk', 'key.kdb', 'export.1pux', 'vpn.ovpn', 'secret.wallet',
    'login.keychain', 'mail.olm', 'outlook.olk', 'msg.msf', 'store.dbx', '.netrc',
    'app.exe', 'photo.jpg', 'random.dat'
  ]
  const expectedSafe = ['cache.bin', 'session.tmp', 'f_000001', 'index']
  const rows = [...riskyNames, ...expectedSafe].map(name => {
    const target = path.win32.join('C:\\Apps\\SomeApp\\Cache', name)
    const explanation = explainFile({ name, path: target })
    return item(name, target, explanation.kind, adjustRiskForExplanation('safe', explanation))
  })
  const safeRows = rows.filter(row => row.risk === 'safe')
  const review = await reviewCleanupCandidates(safeRows, { lstat: async () => fileStat })
  const partition = partitionCleanupCandidates(safeRows, review)
  assert.deepEqual(partition.allowedItems.map(row => row.id).sort(), expectedSafe.sort())
  assert.equal(partition.allowedItems.some(row => riskyNames.includes(row.id)), false)
})
