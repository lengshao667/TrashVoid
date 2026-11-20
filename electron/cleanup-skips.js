// Cleanup never asks Windows for administrator rights. When the current account
// cannot remove an item, the item is left in place and reported as skipped, so a
// protected system file never turns into a failed cleanup round.

const PERMISSION_SKIP_REASON = '当前账户没有足够的权限，已跳过。'

const PERMISSION_CODES = new Set(['EACCES', 'EPERM', 'ERROR_ACCESS_DENIED'])

function isPermissionDenied(error) {
  if (!error) return false
  const code = String(error.code || error.errno || '')
  if (PERMISSION_CODES.has(code)) return true
  const text = `${error.message || ''} ${error.stderr || ''} ${error.storageMessage || ''}`
  return /\baccess is denied\b|\baccess denied\b|拒绝访问|需要提升权限|没有足够的权限|权限不足/i.test(text)
}

function skippedEntry(targetPath, reason) {
  const value = String(targetPath || '')
  return { path: value, name: value.split(/[\\/]/).filter(Boolean).pop() || value, reason }
}

module.exports = { PERMISSION_SKIP_REASON, isPermissionDenied, skippedEntry }
