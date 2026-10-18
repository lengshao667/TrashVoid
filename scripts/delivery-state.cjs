const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createHash, randomUUID } = require('node:crypto')
const { acquireWindowsFileLease } = require('../electron/file-operation-lock')

const hashFile = async filename => createHash('sha256').update(await fs.readFile(filename)).digest('hex')
const stateDirectory = root => path.join(root, '.trashvoid-delivery')
const receiptPath = root => path.join(stateDirectory(root), 'verified.json')
const activePath = root => path.join(stateDirectory(root), 'active-update.json')
// Keep exclusive OS handles outside Vite's recursively watched workspace.
// Verification records stay in the workspace; only the opaque mutex moves.
const workspaceLockPath = root => path.join(os.tmpdir(), 'trashvoid-delivery-locks', createHash('sha256').update(path.resolve(root).toLowerCase()).digest('hex') + '.lock')

async function plainPath(target) {
  let current = path.resolve(target)
  while (true) {
    try { if ((await fs.lstat(current)).isSymbolicLink()) throw Error('交付路径包含链接，已停止。') }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    const parent = path.dirname(current); if (parent === current) break; current = parent
  }
}
async function inputFingerprint(root) {
  const files = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'vite.config.js', 'build/installer.nsh', 'build/trashvoid.ico']
  async function walk(relative) {
    for (const entry of await fs.readdir(path.join(root, relative), { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw Error('交付源码包含链接，已停止。')
      const filename = path.posix.join(relative, entry.name)
      if (entry.isDirectory()) await walk(filename)
      else if (entry.isFile()) files.push(filename)
    }
  }
  for (const directory of ['src', 'electron', 'scripts']) await walk(directory)
  const hash = createHash('sha256')
  for (const filename of files.sort()) { await plainPath(path.join(root, filename)); hash.update(filename + '\0').update(await fs.readFile(path.join(root, filename))).update('\0') }
  return hash.digest('hex')
}
async function directoryManifest(directory) {
  const files = []
  async function walk(relative = '') {
    for (const entry of await fs.readdir(path.join(directory, relative), { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw Error('候选程序包含链接，已停止。')
      const filename = path.posix.join(relative, entry.name)
      if (entry.isDirectory()) await walk(filename)
      else if (entry.isFile()) files.push({ path: filename, sha256: await hashFile(path.join(directory, filename)) })
    }
  }
  await plainPath(directory); await walk()
  return files.sort((a, b) => a.path.localeCompare(b.path))
}
async function writeState(filename, value, kind) {
  await plainPath(filename)
  try { if (JSON.parse(await fs.readFile(filename, 'utf8')).kind !== kind) throw Error('交付记录归属不明，已保留。') }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  await fs.mkdir(path.dirname(filename), { recursive: true })
  const stage = filename + '.stage-' + randomUUID()
  try { await fs.writeFile(stage, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 }); await fs.rename(stage, filename) }
  finally { await fs.unlink(stage).catch(error => { if (error.code !== 'ENOENT') throw error }) }
}
async function withLock(filename, task) {
  await plainPath(filename); await fs.mkdir(path.dirname(filename), { recursive: true })
  let lease
  try { lease = await acquireWindowsFileLease(filename) }
  catch (error) { throw Error(error.code === 'TV_OPERATION_BUSY' ? '已有打包、验收或更新正在进行，请完成后再试。' : '无法取得交付保护，已停止打包或更新。') }
  const assertHeld = () => { if (!lease.isHeld()) throw Error('交付保护已失效，本次已停止。') }
  try { assertHeld(); return await task({ ...lease, lockFile: filename, assertHeld }) }
  finally { await lease.release() }
}
const withDeliveryLock = (root, task) => withLock(workspaceLockPath(root), task)
const withInstallLock = (directory, task) => withLock(path.join(os.tmpdir(), 'trashvoid-install-locks', createHash('sha256').update(path.resolve(directory).toLowerCase()).digest('hex') + '.lock'), task)

async function validateReceipt(root, candidate) {
  const filename = receiptPath(root)
  await plainPath(filename)
  let receipt
  try { receipt = JSON.parse(await fs.readFile(filename, 'utf8')) }
  catch { throw Error('没有可用的完整验收记录。请先运行 pnpm deliver。') }
  if (receipt.kind !== 'TV-verified-delivery-v1' || !receipt.id || receipt.sourceHash !== await inputFingerprint(root)) throw Error('源码已变化，旧验收记录不能用于更新。请重新运行 pnpm deliver。')
  if (!path.isAbsolute(receipt.archive || '') || !path.isAbsolute(receipt.installer || '') || !path.isAbsolute(receipt.report || '')) throw Error('交付记录中的位置无效。')
  if (candidate && path.resolve(candidate).toLowerCase() !== path.resolve(receipt.archive).toLowerCase()) throw Error('指定候选包不是本轮已验收版本，未更新。')
  await plainPath(receipt.report); await plainPath(receipt.installer)
  if (await hashFile(receipt.report) !== receipt.reportHash) throw Error('验收报告已变化，未更新。')
  const report = JSON.parse(await fs.readFile(receipt.report, 'utf8'))
  const { requiredCheckSteps } = require('./release-check.cjs')
  const profile = receipt.verificationProfile || 'full', expected = requiredCheckSteps(profile)
  if ((report.profile || 'full') !== profile) throw Error('验收报告的检查范围与交付记录不同，未更新。')
  if (report.passed !== true || !Array.isArray(report.steps) || report.steps.length !== expected.length || report.steps.some((step, index) => step.passed !== true || step.name !== expected[index])) throw Error(profile === 'full' ? '完整验收尚未通过，未更新。' : '专项交付检查尚未通过，未更新。')
  if (await hashFile(receipt.installer) !== receipt.installerHash || await hashFile(receipt.archive) !== receipt.archiveHash) throw Error('安装包已被另一次构建覆盖，未更新。请重新验收。')
  const manifest = await directoryManifest(path.dirname(path.dirname(receipt.archive)))
  if (JSON.stringify(manifest) !== JSON.stringify(receipt.files)) throw Error('完整程序内容与验收记录不同，未更新。')
  return receipt
}
async function validateActiveUpdate(root, archive, installed, childPid, session) {
  await plainPath(activePath(root))
  const active = JSON.parse(await fs.readFile(activePath(root), 'utf8'))
  if (!session || active.kind !== 'TV-active-update-v1' || active.session !== session || active.childPid !== Number(childPid) ||
      active.installed !== path.resolve(installed) || active.archive !== path.resolve(archive)) throw Error('不是统一交付入口发起的更新，已停止。')
  for (const pid of [active.ownerPid, active.helperPid, active.targetHelperPid]) { if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('交付保护记录无效。'); try { process.kill(pid, 0) } catch { throw Error('交付任务已结束或保护已失效，未更新。') } }
  // The private helper must still own the Windows exclusive file handle.
  const expectedTargetLock = path.join(os.tmpdir(), 'trashvoid-install-locks', createHash('sha256').update(path.resolve(path.dirname(path.dirname(installed))).toLowerCase()).digest('hex') + '.lock')
  if (active.targetLockFile !== expectedTargetLock) throw Error('安装目录的保护记录不匹配。')
  for (const filename of [workspaceLockPath(root), expectedTargetLock]) {
    let handle
    try { handle = await fs.open(filename, 'r') }
    catch (error) { if (error.code !== 'EBUSY') throw Error('无法确认交付保护，未更新。') }
    if (handle) { await handle.close(); throw Error('交付保护已释放，未更新。') }
  }
  const receipt = await validateReceipt(root, archive)
  if (receipt.id !== active.receiptId) throw Error('交付版本已经变化，旧任务不能覆盖新版。')
  return receipt
}

module.exports = { hashFile, plainPath, inputFingerprint, directoryManifest, stateDirectory, receiptPath, activePath, writeState, withDeliveryLock, withInstallLock, validateReceipt, validateActiveUpdate }
