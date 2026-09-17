const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { promisify } = require('node:util')

const execFileAsync = promisify(execFile)
const MAX_TRANSFER_ENTRIES = 200000
const MIN_FREE_RESERVE_BYTES = 64 * 1024 * 1024

class TransferError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'TransferError'
    this.code = code
  }
}

function fail(code, message) {
  throw new TransferError(code, message)
}

function normalizedAbsolute(targetPath) {
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath)) {
    fail('invalid-path', '只能迁移本机磁盘上的绝对路径。')
  }
  const resolved = path.resolve(targetPath)
  if (path.parse(resolved).root.startsWith('\\\\')) {
    fail('network-path', '暂不支持网络磁盘或共享目录迁移。')
  }
  return resolved
}

function normalizedKey(targetPath) {
  return path.resolve(targetPath).toLowerCase()
}

function isSamePath(left, right) {
  return normalizedKey(left) === normalizedKey(right)
}

function isSameOrInside(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function existingProtectedRoots() {
  return [
    process.env.SystemRoot,
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.ProgramData,
    process.env.APPDATA,
    process.env.LOCALAPPDATA
  ].filter((item) => item && path.isAbsolute(item)).map((item) => path.resolve(item))
}

function protectedSourceReason(targetPath) {
  const resolved = path.resolve(targetPath)
  const root = path.parse(resolved).root
  if (isSamePath(root, resolved)) return '不能迁移整个磁盘。'
  if (isSamePath(os.homedir(), resolved)) return '不能迁移整个用户目录。请选择其中的文件或子文件夹。'
  const driveRelative = path.relative(root, resolved).split(path.sep).filter(Boolean)
  if (/^(?:windows|program files(?: \(x86\))?|programdata)$/i.test(driveRelative[0] || '')) {
    return '这是系统或软件管理的目录，直接迁移可能导致 Windows 或软件损坏。'
  }
  if (driveRelative.some((part) => /^appdata$/i.test(part))) {
    return '这是系统或软件管理的目录，直接迁移可能导致 Windows 或软件损坏。'
  }
  const protectedRoot = existingProtectedRoots().find((candidate) => isSameOrInside(candidate, resolved))
  if (protectedRoot) return '这是系统或软件管理的目录，直接迁移可能导致 Windows 或软件损坏。'
  if (/[/\\](?:\$Recycle\.Bin|System Volume Information)(?:[/\\]|$)/i.test(resolved)) {
    return '这是 Windows 管理的磁盘目录，不能迁移。'
  }
  return ''
}

async function pathExists(targetPath) {
  try {
    await fsp.lstat(targetPath)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

function manifestEntry(relativePath, stat, type) {
  return {
    relativePath,
    type,
    size: type === 'file' ? stat.size : 0,
    mtimeMs: type === 'file' ? stat.mtimeMs : 0,
    mode: stat.mode
  }
}

async function collectManifest(sourcePath) {
  const sourceStat = await fsp.lstat(sourcePath)
  if (sourceStat.isSymbolicLink()) fail('reparse-point', '来源本身是链接或目录联接，为避免越界访问不能迁移。')
  if (!sourceStat.isFile() && !sourceStat.isDirectory()) fail('unsupported-type', '目前只支持普通文件和文件夹。')

  if (sourceStat.isFile()) {
    return {
      kind: 'file',
      entries: [manifestEntry('', sourceStat, 'file')],
      bytes: sourceStat.size,
      fileCount: 1,
      directoryCount: 0
    }
  }

  const entries = []
  const stack = [{ absolutePath: sourcePath, relativePath: '' }]
  let bytes = 0
  let fileCount = 0
  let directoryCount = 0

  while (stack.length > 0) {
    const current = stack.pop()
    let children
    try {
      children = await fsp.readdir(current.absolutePath, { withFileTypes: true })
    } catch {
      fail('unreadable-source', `无法读取“${current.absolutePath}”，请关闭占用它的软件后重试。`)
    }

    for (const child of children) {
      const absolutePath = path.join(current.absolutePath, child.name)
      const relativePath = current.relativePath ? path.join(current.relativePath, child.name) : child.name
      let stat
      try {
        stat = await fsp.lstat(absolutePath)
      } catch {
        fail('source-changed', '检查期间来源发生了变化，请重新开始迁移。')
      }
      if (stat.isSymbolicLink()) {
        fail('reparse-point', `“${relativePath}”是链接或目录联接，为避免复制到目录范围之外，已停止迁移。`)
      }
      if (stat.isDirectory()) {
        entries.push(manifestEntry(relativePath, stat, 'directory'))
        stack.push({ absolutePath, relativePath })
        directoryCount += 1
      } else if (stat.isFile()) {
        entries.push(manifestEntry(relativePath, stat, 'file'))
        bytes += stat.size
        fileCount += 1
      } else {
        fail('unsupported-type', `“${relativePath}”不是普通文件，已停止迁移。`)
      }
      if (entries.length > MAX_TRANSFER_ENTRIES) {
        fail('too-many-files', `内容超过 ${MAX_TRANSFER_ENTRIES.toLocaleString('zh-CN')} 项，暂不适合由 TrashVoid 自动迁移。`)
      }
    }
    if (entries.length > 0 && entries.length % 500 === 0) {
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  entries.sort((left, right) => left.relativePath.localeCompare(right.relativePath, 'zh-CN'))
  return { kind: 'directory', entries, bytes, fileCount, directoryCount }
}

function manifestsMatch(expected, actual) {
  if (expected.kind !== actual.kind || expected.entries.length !== actual.entries.length) return false
  if (expected.bytes !== actual.bytes || expected.fileCount !== actual.fileCount) return false
  const actualEntries = new Map(actual.entries.map((entry) => [entry.relativePath.toLowerCase(), entry]))
  return expected.entries.every((entry) => {
    const current = actualEntries.get(entry.relativePath.toLowerCase())
    if (!current) return false
    return entry.relativePath === current.relativePath
      && entry.type === current.type
      && entry.size === current.size
      && Math.abs(entry.mtimeMs - current.mtimeMs) < 2
  })
}

function broadUserFolders() {
  const home = os.homedir()
  return ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos', 'Music']
    .map((name) => path.join(home, name))
}

function isBroadUserFolder(targetPath) {
  const commonNames = new Set(['desktop', 'documents', 'download', 'downloads', 'pictures', 'videos', 'music'])
  return broadUserFolders().some((folder) => isSamePath(folder, targetPath))
    || commonNames.has(path.basename(targetPath).toLowerCase())
}

function comparableSoftwareName(value) {
  return String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

function isDedicatedSoftwareFolder(folderPath, software) {
  const folderName = comparableSoftwareName(path.basename(folderPath))
  const appName = comparableSoftwareName(software.name)
  const executableName = comparableSoftwareName(path.basename(software.executablePath || '', path.extname(software.executablePath || '')))
  const genericNames = new Set(['app', 'apps', 'application', 'applications', 'bin', 'program', 'programs', 'software', 'tool', 'tools', 'x64', 'x86'])
  if (folderName.length < 3) return false
  if (genericNames.has(folderName)) return false
  return [appName, executableName].some((name) => {
    if (name.length < 3) return false
    if (name === folderName) return true
    return folderName.length >= 5 && (name.includes(folderName) || folderName.includes(name))
  })
}

function applicationPlatform(software) {
  const text = [software.name, software.publisher, software.location, software.executablePath]
    .filter(Boolean).join(' ').toLowerCase()
  if (/steam|steamapps/.test(text)) return 'Steam'
  if (/epic games|epicgames/.test(text)) return 'Epic Games'
  if (/gog(?: galaxy| games)?/.test(text)) return 'GOG Galaxy'
  if (/xboxgames|xbox app/.test(text)) return 'Xbox'
  if (/mihoyo|hoyoplay|hoyoverse/.test(text)) return 'HoYoPlay'
  return ''
}

function assessApplicationTransfer(software) {
  if (!software || typeof software !== 'object') {
    return { status: 'blocked', method: 'blocked', title: '无法判断迁移方式', reason: '应用信息已经失效，请刷新应用列表。' }
  }
  const identity = [software.name, software.publisher, software.location, software.executablePath, software.launchTarget]
    .filter(Boolean).join(' ').toLowerCase()
  const isStoreApplication = ['store-app', 'appx', 'msix'].includes(software.source) ||
    /[/\\]windowsapps[/\\]|(?:^|\s)[\w.]+![\w.]+(?:\s|$)/i.test(identity)
  if (isStoreApplication) {
    return {
      status: 'external', method: 'windows', title: '由 Windows 管理迁移',
      reason: '这是 Windows 商店或系统托管应用。TrashVoid 不移动它的受保护文件，应由 Windows 处理权限、注册信息和应用路径。',
      action: 'open-uninstall-settings'
    }
  }
  if (software.purposeCategory === 'system-component' || software.purposeCategory === 'input-method' ||
      /\b(driver|chipset|runtime|redistributable|framework)\b|驱动|运行库/i.test(identity)) {
    return {
      status: 'blocked', method: 'blocked', title: '不适合辅助迁移',
      reason: '该应用可能包含系统组件、驱动、服务或固定路径依赖。移动后可能影响 Windows 或其他应用，因此本次不会迁移。'
    }
  }
  const platform = applicationPlatform(software)
  if (platform && (software.purposeCategory === 'game' || software.purposeCategory === 'game-platform')) {
    return {
      status: 'external', method: 'platform', platform, title: `建议使用 ${platform} 自带迁移`,
      reason: `${platform} 会同步修改游戏库清单、更新路径和启动记录，比通用文件迁移更可靠。TrashVoid 不会绕过平台直接搬动。`
    }
  }
  if (software.source === 'installed-registry') {
    return {
      status: 'external', method: 'windows', title: '建议由 Windows 或安装程序处理',
      reason: '这是安装型应用，可能依赖注册表、服务和更新程序。请使用 Windows 的“移动”，或卸载后重新安装到目标磁盘。',
      action: 'open-uninstall-settings'
    }
  }
  const resolved = resolveSoftwareTransferSource(software)
  if (resolved.status !== 'ready') {
    return {
      ...resolved,
      status: resolved.action ? 'external' : 'blocked',
      method: resolved.action ? 'windows' : 'blocked',
      title: resolved.action ? '建议使用官方方式迁移' : '无法安全确认迁移范围'
    }
  }
  return {
    status: 'ready',
    method: software.source === 'downloaded-portable' ? 'portable' : 'assisted',
    title: software.source === 'downloaded-portable' ? '可由 TrashVoid 辅助迁移' : '可以尝试辅助迁移',
    reason: software.source === 'downloaded-portable'
      ? '这是可确认归属的便携应用。TrashVoid 会复制完整内容、逐项校验，再安全切换位置。'
      : '已找到独立应用目录，但仍无法像开发者一样掌握全部注册表和服务依赖，迁移后需要确认应用能够正常启动。',
    safeguards: ['复制完成后逐个校验', '失败时保留原位置', '原内容只移入回收站，不永久删除']
  }
}

function resolveSoftwareTransferSource(software) {
  if (!software || typeof software !== 'object') {
    return { status: 'blocked', reason: '软件信息已经失效，请刷新软件列表。' }
  }
  if (software.source === 'installed-registry') {
    return {
      status: 'blocked',
      reason: '这是安装型软件，直接搬动目录可能破坏注册表、服务和更新功能。请在 Windows 设置中使用“移动”，或卸载后重新安装到目标磁盘。',
      action: 'open-uninstall-settings'
    }
  }

  let sourcePath = ''
  if (software.source === 'desktop-shortcut') {
    sourcePath = String(software.sizePath || '')
    if (!sourcePath && software.executablePath) sourcePath = path.dirname(software.executablePath)
    if (isBroadUserFolder(sourcePath) || !isDedicatedSoftwareFolder(sourcePath, software)) {
      return {
        status: 'blocked',
        reason: '这个程序所在文件夹可能还包含其他软件或个人文件，无法自动确认归属。请改用“选择文件夹”，手动选择它的独立目录。'
      }
    }
  } else if (software.source === 'downloaded-portable') {
    const executablePath = String(software.executablePath || software.location || '')
    if (executablePath) {
      const parent = path.dirname(executablePath)
      if (isBroadUserFolder(parent)) sourcePath = executablePath
      else if (isDedicatedSoftwareFolder(parent, software)) sourcePath = parent
      else {
        return {
          status: 'blocked',
          reason: '无法确认这个程序是否依赖同目录的其他文件。请改用“选择文件夹”，手动选择它的完整独立目录。'
        }
      }
    }
  }

  if (!sourcePath || !path.isAbsolute(sourcePath)) {
    return {
      status: 'blocked',
      reason: '没有找到可确认归属的软件文件夹，不能直接迁移。'
    }
  }
  const protectedReason = protectedSourceReason(sourcePath)
  if (protectedReason) {
    return {
      status: 'blocked',
      reason: `${protectedReason} 请使用软件自己的迁移功能，或卸载后重新安装到目标磁盘。`,
      action: software.uninstallAvailable ? 'open-uninstall-settings' : null
    }
  }
  return {
    status: 'ready',
    sourcePath: path.resolve(sourcePath),
    contextType: 'software',
    label: String(software.name || path.basename(sourcePath))
  }
}

async function inspectTransferSource(sourcePath, { contextType = 'selection', label = '' } = {}) {
  const resolved = normalizedAbsolute(sourcePath)
  const protectedReason = protectedSourceReason(resolved)
  if (protectedReason) fail('protected-source', protectedReason)
  const stat = await fsp.lstat(resolved).catch(() => null)
  if (!stat) fail('missing-source', '来源已经不存在，请重新选择。')
  if (stat.isSymbolicLink()) fail('reparse-point', '来源是链接或目录联接，不能再次迁移。')
  if (!stat.isFile() && !stat.isDirectory()) fail('unsupported-type', '目前只支持普通文件和文件夹。')
  return {
    sourcePath: resolved,
    name: label || path.basename(resolved),
    kind: stat.isDirectory() ? 'directory' : 'file',
    contextType
  }
}

async function availableBytes(directory) {
  if (typeof fsp.statfs !== 'function') return Number.POSITIVE_INFINITY
  const stats = await fsp.statfs(directory)
  return Number(stats.bavail) * Number(stats.bsize)
}

async function prepareTransfer({ sourcePath, destinationRoot, contextType = 'selection', label = '' }) {
  const source = await inspectTransferSource(sourcePath, { contextType, label })
  const destination = normalizedAbsolute(destinationRoot)
  const destinationReason = protectedSourceReason(destination)
  if (destinationReason && !isSamePath(path.parse(destination).root, destination)) {
    fail('protected-destination', '目标位置由系统或其他软件管理，请选择普通文件夹。')
  }
  const destinationStat = await fsp.lstat(destination).catch(() => null)
  if (!destinationStat?.isDirectory() || destinationStat.isSymbolicLink()) {
    fail('invalid-destination', '目标位置不是可用的普通文件夹。')
  }
  if (isSameOrInside(source.sourcePath, destination)) {
    fail('nested-destination', '目标位置不能放在来源文件夹内部。')
  }

  const destinationPath = path.join(destination, path.basename(source.sourcePath))
  if (isSamePath(source.sourcePath, destinationPath)) fail('same-destination', '来源和目标位置相同。')
  if (await pathExists(destinationPath)) fail('destination-exists', `目标位置已经有同名内容：“${destinationPath}”。`)

  const manifest = await collectManifest(source.sourcePath)
  const freeBytes = await availableBytes(destination)
  const reserveBytes = Math.max(MIN_FREE_RESERVE_BYTES, Math.ceil(manifest.bytes * 0.05))
  if (Number.isFinite(freeBytes) && freeBytes < manifest.bytes + reserveBytes) {
    fail('insufficient-space', '目标磁盘空间不足，需要额外保留至少 5% 或 64 MB 的安全余量。')
  }

  const id = crypto.randomUUID()
  const sameVolume = path.parse(source.sourcePath).root.toLowerCase() === path.parse(destination).root.toLowerCase()
  return {
    id,
    sourcePath: source.sourcePath,
    destinationRoot: destination,
    destinationPath,
    stagePath: path.join(destination, `.trashvoid-${id}.partial`),
    backupPath: path.join(path.dirname(source.sourcePath), `.trashvoid-${id}.original`),
    name: source.name,
    kind: manifest.kind,
    contextType: source.contextType,
    keepCompatibilityLink: manifest.kind === 'directory',
    sameVolume,
    manifest,
    bytes: manifest.bytes,
    fileCount: manifest.fileCount,
    directoryCount: manifest.directoryCount,
    freeBytes,
    createdAt: Date.now()
  }
}

function publicTransferPlan(plan) {
  return {
    sourcePath: plan.sourcePath,
    destinationPath: plan.destinationPath,
    name: plan.name,
    kind: plan.kind,
    contextType: plan.contextType,
    keepCompatibilityLink: plan.keepCompatibilityLink,
    sameVolume: plan.sameVolume,
    bytes: plan.bytes,
    fileCount: plan.fileCount,
    directoryCount: plan.directoryCount,
    freeBytes: plan.freeBytes
  }
}

function abortError() {
  const error = new Error('迁移已取消，原内容没有改变。')
  error.name = 'AbortError'
  return error
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError()
}

async function copyFileAndHash(sourcePath, destinationPath, signal, onBytes) {
  await fsp.mkdir(path.dirname(destinationPath), { recursive: true })
  const source = fs.createReadStream(sourcePath)
  const destination = fs.createWriteStream(destinationPath, { flags: 'wx' })
  const hash = crypto.createHash('sha256')
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
        hash.update(chunk)
        onBytes(chunk.length)
      callback(null, chunk)
    }
  })
  await pipeline(source, meter, destination, { signal })
  return hash.digest('hex')
}

async function hashFile(targetPath, signal, onBytes) {
  const hash = crypto.createHash('sha256')
  const stream = fs.createReadStream(targetPath)
  const abort = () => stream.destroy(abortError())
  signal?.addEventListener('abort', abort, { once: true })
  try {
    for await (const chunk of stream) {
      throwIfAborted(signal)
      hash.update(chunk)
      onBytes(chunk.length)
    }
  } finally {
    signal?.removeEventListener('abort', abort)
  }
  return hash.digest('hex')
}

function entryPath(root, manifestKind, relativePath) {
  return manifestKind === 'file' ? root : path.join(root, relativePath)
}

async function removeCreatedPath(targetPath) {
  if (!await pathExists(targetPath)) return
  await fsp.rm(targetPath, { recursive: true, force: true })
}

async function rollbackCommit(plan, state) {
  if (state.linkCreated && await pathExists(plan.sourcePath)) {
    await fsp.unlink(plan.sourcePath).catch(() => {})
  }
  const backupExists = await pathExists(plan.backupPath)
  if (state.sourceRenamed && backupExists && !await pathExists(plan.sourcePath)) {
    await fsp.rename(plan.backupPath, plan.sourcePath)
  }
  if (await pathExists(plan.sourcePath)) {
    if (state.finalCreated) await removeCreatedPath(plan.destinationPath).catch(() => {})
    await removeCreatedPath(plan.stagePath).catch(() => {})
  }
}

function reportProgress(onProgress, phase, completedBytes, totalBytes, detail = '') {
  const percentage = totalBytes > 0 ? Math.min(99, Math.round((completedBytes / totalBytes) * 90)) : 0
  onProgress?.({ phase, detail, completedBytes, totalBytes, percentage })
}

async function executeTransfer(plan, { trashItem, onProgress, signal, runningCheck } = {}) {
  if (!plan?.manifest || typeof trashItem !== 'function') fail('invalid-plan', '迁移计划已经失效，请重新选择。')
  if (Date.now() - plan.createdAt > 30 * 60 * 1000) fail('expired-plan', '迁移计划已过期，请重新检查。')
  throwIfAborted(signal)

  const state = { stageCreated: false, finalCreated: false, sourceRenamed: false, linkCreated: false }
  const totalBytes = Math.max(1, plan.bytes * 2)
  let completedBytes = 0
  const addProgress = (bytes, phase, detail) => {
    completedBytes += bytes
    reportProgress(onProgress, phase, completedBytes, totalBytes, detail)
  }

  try {
    if (plan.contextType === 'software' && typeof runningCheck === 'function') {
      const running = await runningCheck(plan.sourcePath)
      if (running?.length) fail('software-running', `请先关闭 ${running.slice(0, 3).join('、')}，再开始迁移。`)
    }
    const currentManifest = await collectManifest(plan.sourcePath)
    if (!manifestsMatch(plan.manifest, currentManifest)) fail('source-changed', '来源内容已发生变化，请重新检查后再迁移。')
    if (await pathExists(plan.destinationPath) || await pathExists(plan.stagePath) || await pathExists(plan.backupPath)) {
      fail('path-conflict', '迁移位置出现了同名内容，请重新选择目标位置。')
    }

    reportProgress(onProgress, 'copying', 0, totalBytes, '正在复制到临时位置')
    if (plan.kind === 'directory') {
      await fsp.mkdir(plan.stagePath)
      state.stageCreated = true
      const directories = plan.manifest.entries
        .filter((entry) => entry.type === 'directory')
        .sort((left, right) => left.relativePath.split(path.sep).length - right.relativePath.split(path.sep).length)
      for (const entry of directories) {
        throwIfAborted(signal)
        await fsp.mkdir(path.join(plan.stagePath, entry.relativePath), { recursive: true })
      }
    } else {
      state.stageCreated = true
    }

    const expectedHashes = new Map()
    for (const entry of plan.manifest.entries.filter((item) => item.type === 'file')) {
      throwIfAborted(signal)
      const sourceFile = entryPath(plan.sourcePath, plan.kind, entry.relativePath)
      const destinationFile = entryPath(plan.stagePath, plan.kind, entry.relativePath)
      const digest = await copyFileAndHash(sourceFile, destinationFile, signal, (bytes) => {
        addProgress(bytes, 'copying', entry.relativePath || path.basename(plan.sourcePath))
      })
      expectedHashes.set(entry.relativePath, digest)
      await fsp.utimes(destinationFile, new Date(), new Date(entry.mtimeMs)).catch(() => {})
    }

    reportProgress(onProgress, 'verifying', completedBytes, totalBytes, '正在逐个校验文件')
    for (const entry of plan.manifest.entries.filter((item) => item.type === 'file')) {
      throwIfAborted(signal)
      const destinationFile = entryPath(plan.stagePath, plan.kind, entry.relativePath)
      const stat = await fsp.stat(destinationFile)
      if (stat.size !== entry.size) fail('verification-failed', `“${entry.relativePath || plan.name}”大小校验失败，原文件未改变。`)
      const digest = await hashFile(destinationFile, signal, (bytes) => {
        addProgress(bytes, 'verifying', entry.relativePath || path.basename(plan.sourcePath))
      })
      if (digest !== expectedHashes.get(entry.relativePath)) {
        fail('verification-failed', `“${entry.relativePath || plan.name}”内容校验失败，原文件未改变。`)
      }
    }

    const finalSourceManifest = await collectManifest(plan.sourcePath)
    if (!manifestsMatch(plan.manifest, finalSourceManifest)) {
      fail('source-changed', '复制期间来源内容发生了变化，已取消切换，原文件未改变。')
    }
    throwIfAborted(signal)

    onProgress?.({ phase: 'switching', detail: '校验通过，正在安全切换位置', completedBytes: totalBytes, totalBytes, percentage: 94 })
    await fsp.rename(plan.stagePath, plan.destinationPath)
    state.stageCreated = false
    state.finalCreated = true
    await fsp.rename(plan.sourcePath, plan.backupPath)
    state.sourceRenamed = true

    if (plan.keepCompatibilityLink) {
      await fsp.symlink(plan.destinationPath, plan.sourcePath, 'junction')
      state.linkCreated = true
      const [linkedPath, destinationRealPath] = await Promise.all([
        fsp.realpath(plan.sourcePath),
        fsp.realpath(plan.destinationPath)
      ])
      if (!isSamePath(linkedPath, destinationRealPath)) fail('link-failed', '兼容入口校验失败，正在恢复原位置。')
    }

    onProgress?.({ phase: 'recycling', detail: '正在把原内容放入回收站', completedBytes: totalBytes, totalBytes, percentage: 98 })
    try {
      await trashItem(plan.backupPath)
      state.sourceRenamed = false
    } catch (error) {
      if (await pathExists(plan.backupPath)) throw error
      state.sourceRenamed = false
    }

    onProgress?.({ phase: 'complete', detail: '迁移完成', completedBytes: totalBytes, totalBytes, percentage: 100 })
    return {
      status: 'moved',
      sourcePath: plan.sourcePath,
      destinationPath: plan.destinationPath,
      bytes: plan.bytes,
      fileCount: plan.fileCount,
      compatibilityLink: plan.keepCompatibilityLink,
      originalInRecycleBin: true,
      sameVolume: plan.sameVolume
    }
  } catch (error) {
    onProgress?.({ phase: 'rolling-back', detail: '正在恢复原位置', completedBytes, totalBytes, percentage: 0 })
    await rollbackCommit(plan, state)
    await removeCreatedPath(plan.stagePath).catch(() => {})
    if (error.name === 'AbortError') throw error
    if (error instanceof TransferError) throw error
    throw new TransferError('transfer-failed', `迁移未完成，原位置已保留：${error.message || '文件可能正在使用中'}`)
  }
}

function encodePowerShell(script) {
  return Buffer.from(script, 'utf16le').toString('base64')
}

async function runningProcessesInside(sourcePath) {
  if (process.platform !== 'win32') return []
  const powershellPath = process.env.SystemRoot
    ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe'
  const source = path.resolve(sourcePath).replace(/'/g, "''")
  const script = `
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $root = '${source}'
    $items = @(Get-Process -ErrorAction SilentlyContinue | ForEach-Object {
      try {
        if ($_.Path -and ($_.Path -ieq $root -or $_.Path.StartsWith($root.TrimEnd('\\') + '\\', [StringComparison]::OrdinalIgnoreCase))) {
          $_.ProcessName
        }
      } catch {}
    } | Select-Object -Unique)
    @($items) | ConvertTo-Json -Compress
  `
  try {
    const { stdout } = await execFileAsync(powershellPath, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-EncodedCommand', encodePowerShell(script)
    ], { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 })
    const parsed = JSON.parse(String(stdout || '[]').trim() || '[]')
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch {
    fail('process-check-failed', '无法确认软件是否已经关闭，本次没有迁移。')
  }
}

module.exports = {
  assessApplicationTransfer,
  TransferError,
  collectManifest,
  executeTransfer,
  inspectTransferSource,
  manifestsMatch,
  prepareTransfer,
  protectedSourceReason,
  publicTransferPlan,
  resolveSoftwareTransferSource,
  runningProcessesInside
}
