const fs = require('node:fs/promises')
const { fileIdentity, sameIdentity } = require('./file-operation-guard')

async function recycleWithCheckedFallback(target, primary, fallback, { lstat = fs.lstat, expectedIdentity } = {}) {
  const before = await lstat(target, { bigint: true })
  if (expectedIdentity && (before.isSymbolicLink() || before.ino === 0n || before.dev === 0n || !sameIdentity(before, expectedIdentity))) {
    throw Object.assign(new Error('文件已经变化或无法确认身份，本次没有处理。'), {
      code: 'ESTALE', storageMessage: '文件已经变化或无法确认身份，本次没有处理。'
    })
  }
  try { return await primary(target) } catch (primaryError) {
    let after
    try { after = await lstat(target, { bigint: true }) } catch {}
    if (!after || before.isSymbolicLink() || after.isSymbolicLink() || before.ino === 0n || before.dev === 0n || !sameIdentity(after, fileIdentity(before))) {
      throw Object.assign(new Error('文件已经变化或无法确认身份，本次没有继续重试。'), {
        code: 'ESTALE', storageMessage: '文件已经变化或无法确认身份，本次没有继续重试。', cause: primaryError
      })
    }
    try { return await fallback(target) } catch (fallbackError) {
      fallbackError.cause = primaryError
      throw fallbackError
    }
  }
}
module.exports = { recycleWithCheckedFallback }
