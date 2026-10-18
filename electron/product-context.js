const fs = require('node:fs/promises')
const path = require('node:path')
const { identityText, productName } = require('./program-version')
const { readIdentityMetadata, safeMetadataPath } = require('./identity-metadata')

const CONTAINERS = /^(?:downloads?|desktop|documents|pictures|videos|music|program files(?: \(x86\))?|appdata|local|roaming|programdata|common|steamapps|games?|apps?|tools|resources|assets|data|下载|桌面|文档|游戏|软件)$/i
const RUNTIME_NAMES = new Set(['game.exe', 'nw.exe', 'electron.exe'])

async function regularFile(target) {
  const stat = await fs.lstat(target).catch(() => null)
  return Boolean(stat?.isFile() && !stat.isSymbolicLink() && await safeMetadataPath(target))
}
function within(target, root) {
  const relative = path.relative(root, target)
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
}
function jsonFields(buffer, project) {
  const parsed = JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, ''))
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? project(parsed) : null
}
function productFact(name, publisher, engine, source, privacy = false) {
  return { name: productName(name), publisher: identityText(publisher), engine, source,
    // A development project name can be private; do not send it merely because a package exists.
    publicIdentity: !privacy }
}
function gameTitle(value) {
  // Window titles sometimes append control hints. Keep the product title, not a key legend.
  return productName(identityText(value, 512).replace(/\s*[~～]\s*[A-Z]\s*(?:开关|跳过|使用|切换|toggle|skip|open|hide|show).*$/i, '').trim())
}
function runtimeProgram(target, root, type, engine) {
  return type === 'file' && (RUNTIME_NAMES.has(path.basename(target).toLowerCase()) ||
    (engine === 'NW.js' && path.dirname(target) === root))
}

async function rpgMaker(root, target, type, engine) {
  const gameRoot = await regularFile(path.join(root, 'www', 'js', 'rpg_core.js')) || await regularFile(path.join(root, 'www', 'js', 'rmmz_core.js')) ? path.join(root, 'www')
    : await regularFile(path.join(root, 'js', 'rpg_core.js')) || await regularFile(path.join(root, 'js', 'rmmz_core.js')) ? root : null
  if (!gameRoot || !await regularFile(path.join(root, 'nw.dll'))) return null
  const base = path.basename(target).toLowerCase()
  if (type === 'file' && !within(target, gameRoot) && !runtimeProgram(target, root, type, engine) && !['package.json', 'nw.dll'].includes(base)) return null
  const data = await readIdentityMetadata(path.join(gameRoot, 'data', 'System.json'), buffer => jsonFields(buffer,
    value => productFact(gameTitle(value.gameTitle), '', 'RPG Maker', '游戏配置与启动组件')), { cacheTag: 'rpg-title' })
  if (!data) return null
  return { ...data, root, role: type === 'folder' ? 'game-directory' : runtimeProgram(target, root, type, engine) ? 'game-program'
    : base === 'system.json' || base === 'package.json' ? 'game-config' : 'game-resource' }
}

async function nwPackage(root, target, type, engine) {
  if (!await regularFile(path.join(root, 'nw.dll'))) return null
  const data = await readIdentityMetadata(path.join(root, 'package.json'), buffer => jsonFields(buffer, value => ({
    ...productFact(value.window?.title || value.productName || value.name, '', 'NW.js', '应用清单与启动组件', value.private === true),
    main: typeof value.main === 'string' ? value.main : ''
  })), { cacheTag: 'nw-package' })
  if (!data || !data.main || /[\x00-\x1f]|^[a-z]+:|^[/\\]|(^|[/\\])\.\.([/\\]|$)/i.test(data.main)) return null
  const main = path.resolve(root, data.main)
  if (!within(main, root) || !await regularFile(main)) return null
  const mainArea = path.dirname(main), base = path.basename(target).toLowerCase()
  if (type === 'file' && target !== main && !(mainArea !== root && within(target, mainArea)) &&
      !runtimeProgram(target, root, type, engine) && !['package.json', 'nw.dll'].includes(base)) return null
  const { main: ignored, ...fact } = data
  return { ...fact, root, role: type === 'folder' ? 'app-directory' : runtimeProgram(target, root, type, engine) ? 'app-program'
    : base === 'package.json' ? 'app-config' : 'app-resource' }
}

async function unityProduct(root, target, type) {
  if (!await regularFile(path.join(root, 'UnityPlayer.dll'))) return null
  const directory = type === 'folder' ? target : path.dirname(target)
  const dataPart = path.relative(root, directory).split(path.sep)[0]
  const dataRoot = dataPart?.toLowerCase().endsWith('_data') ? path.join(root, dataPart)
    : type === 'file' && path.extname(target).toLowerCase() === '.exe' ? path.join(root, path.basename(target, path.extname(target)) + '_Data') : null
  if (!dataRoot || !within(dataRoot, root) || !await regularFile(path.join(dataRoot, 'globalgamemanagers'))) return null
  const data = await readIdentityMetadata(path.join(dataRoot, 'app.info'), buffer => {
    const lines = buffer.toString('utf8').split(/\r?\n/)
    return productFact(lines[1], lines[0], 'Unity', '产品说明与游戏运行组件')
  }, { maxBytes: 2048, cacheTag: 'unity-product' })
  return data ? { ...data, root, role: type === 'folder' ? 'app-directory' : path.extname(target).toLowerCase() === '.exe' ? 'app-program' : 'app-resource' } : null
}

async function steamProduct(target, type) {
  const parts = path.resolve(target).split(path.sep)
  const index = parts.findIndex((part, i) => part.toLowerCase() === 'steamapps' && parts[i + 1]?.toLowerCase() === 'common')
  if (index < 0 || !parts[index + 2]) return null
  const steamapps = parts.slice(0, index + 1).join(path.sep), installDir = parts[index + 2]
  if (!await safeMetadataPath(steamapps)) return null
  let examined = 0, result = null
  const started = Date.now(), stream = await fs.opendir(steamapps)
  for await (const entry of stream) {
    if (++examined > 200 || Date.now() - started > 150) break
    if (!entry.isFile() || !/^appmanifest_\d+\.acf$/i.test(entry.name)) continue
    const data = await readIdentityMetadata(path.join(steamapps, entry.name), buffer => {
      const text = buffer.toString('utf8')
      if (!/^\s*"AppState"\s*\{/i.test(text)) return null
      const field = name => text.match(new RegExp('"' + name + '"\\s+"([^"\\r\\n]{1,160})"', 'i'))?.[1] || ''
      return { installDir: identityText(field('installdir')), ...productFact(field('name'), '', 'Steam', 'Steam 游戏安装清单') }
    }, { maxBytes: 64 * 1024, cacheTag: 'steam-product' })
    if (!data?.name || data.installDir.toLowerCase() !== installDir.toLowerCase()) continue
    if (result && result.name !== data.name) return { conflict: true, source: 'Steam 游戏清单冲突' }
    result = { ...data, root: parts.slice(0, index + 3).join(path.sep), role: type === 'folder' ? 'game-directory' : 'game-resource' }
  }
  if (result) delete result.installDir
  return result
}

async function collectProductContext(target, type, signature) {
  const resolved = path.resolve(target)
  if (!await safeMetadataPath(resolved)) return null
  const steam = await steamProduct(resolved, type).catch(() => null)
  if (steam) return steam
  let root = type === 'folder' ? resolved : path.dirname(resolved)
  for (let depth = 0; depth <= 2; depth++) {
    if (root === path.parse(root).root) break
    if (CONTAINERS.test(path.basename(root))) {
      if (!/^(?:resources|assets|data)$/i.test(path.basename(root))) break
      root = path.dirname(root)
      continue
    }
    const engine = signature?.formatKind === 'executable' ? signature.programIdentity?.engine : ''
    const fact = await rpgMaker(root, resolved, type, engine) || await nwPackage(root, resolved, type, engine) || await unityProduct(root, resolved, type)
    if (fact) return fact
    root = path.dirname(root)
  }
  return null
}

async function collectAssociatedExtraction(archivePath) {
  const extension = path.extname(archivePath).toLowerCase()
  if (!['.zip', '.rar', '.7z'].includes(extension)) return null
  const stem = path.basename(archivePath, extension)
  if (!stem || stem === '.' || stem === '..') return null
  let candidate = path.join(path.dirname(archivePath), stem)
  for (let depth = 0; depth < 3; depth++) {
    const stat = await fs.lstat(candidate).catch(() => null)
    if (!stat?.isDirectory() || !await safeMetadataPath(candidate)) return null
    // Only this exact same-name folder, not other nearby applications or directory trees.
    const fact = await rpgMaker(candidate, candidate, 'folder') || await nwPackage(candidate, candidate, 'folder')
    if (fact?.name) return { ...fact, source: '同名解压目录中的产品配置', inferred: true }
    candidate = path.join(candidate, stem)
  }
  return null
}

module.exports = { collectProductContext, collectAssociatedExtraction }
