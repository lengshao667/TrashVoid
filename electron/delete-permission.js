const fs = require('node:fs/promises')
const path = require('node:path')

// The Windows shell raises its own elevation dialog ("文件夹访问被拒绝") when the
// current account cannot delete a target, and that dialog cannot be suppressed
// from Electron. Probing first keeps it from ever appearing: a folder that is
// not writable for us, plus a target that is not writable either, is reported
// as skipped instead of being handed to the shell.
async function canDeleteWithoutPrompt(target, { access = fs.access, lstat = fs.lstat, constants = fs.constants } = {}) {
  let stat
  try { stat = await lstat(target) } catch { return false }
  if (stat.isSymbolicLink()) return true
  try { await access(path.dirname(target), constants.W_OK); return true } catch {}
  try { await access(target, constants.W_OK); return true } catch { return false }
}

module.exports = { canDeleteWithoutPrompt }
