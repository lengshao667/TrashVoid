'use strict'
const fsp = require('node:fs/promises')
const { sameIdentity } = require('./file-operation-guard')

// Permanent deletion has no undo, so it keeps the same identity check the
// recycle path uses: the object on disk must still be the one the plan
// reviewed, and it must not be a symlink. fs.rm removes both files and
// directories (recursively), which replaces the old fs.rmdir path.
async function deletePermanently(target, expectedIdentity) {
  const before = await fsp.lstat(target, { bigint: true })
  if (before.isSymbolicLink()) {
    throw Object.assign(new Error('目标是符号链接，已跳过。'), { code: 'ESTALE', storageMessage: '目标已变化，已跳过。' })
  }
  if (!expectedIdentity || !sameIdentity(before, expectedIdentity)) {
    throw Object.assign(new Error('目标已经变化，已跳过。'), { code: 'ESTALE', storageMessage: '目标已变化，已跳过。' })
  }
  if (!before.isDirectory()) return fsp.unlink(target)
  await fsp.rm(target, { recursive: true, force: false, maxRetries: 3, retryDelay: 120 })
}

module.exports = { deletePermanently }
