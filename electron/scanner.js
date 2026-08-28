const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { buildCleanupGroups, classifyPath, isSameOrInside } = require('./cleanup-rules')

const DRIVE_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const MAX_ENTRIES_PER_ROOT = 50000
const MAX_MEASURE_MS_PER_ROOT = 5000
const MAX_CLEANUP_ENTRIES_PER_ROOT = 500
const MAX_DATA_ROOT_CANDIDATES = 24

function toGb(bytes) {
  return Number((bytes / 1024 ** 3).toFixed(2))
}

function normalizeDriveLetter(value) {
  const match = String(value).match(/^([A-Za-z]):?$/)
  if (!match) throw new Error('Invalid drive letter')
  return `${match[1].toUpperCase()}:`
}

function driveRoot(letter) {
  return `${normalizeDriveLetter(letter)}\\`
}

function readDriveStats(letter) {
  const normalizedLetter = normalizeDriveLetter(letter)
  const root = driveRoot(normalizedLetter)
  const stats = fs.statfsSync(root)
  const totalBytes = Number(stats.blocks) * Number(stats.bsize)
  const freeBytes = Number(stats.bavail) * Number(stats.bsize)

  return {
    letter: normalizedLetter,
    label: normalizedLetter === 'C:' ? '系统盘' : '本地磁盘',
    totalGb: toGb(totalBytes),
    freeGb: toGb(freeBytes),
    usedGb: toGb(Math.max(0, totalBytes - freeBytes))
  }
}

function listDrives() {
  if (process.platform !== 'win32') return []

  return DRIVE_LETTERS.split('').flatMap((letter) => {
    try {
      return [readDriveStats(letter)]
    } catch {
      return []
    }
  })
}

async function measureDirectory(root, state) {
  const stack = [root]
  const deadline = Date.now() + MAX_MEASURE_MS_PER_ROOT
  let bytes = 0
  let fileCount = 0
  let folderCount = 0
  let unreadableCount = 0
  let truncated = false

  while (stack.length > 0 && fileCount < MAX_ENTRIES_PER_ROOT && Date.now() < deadline) {
    if (state.signal?.aborted) throw new Error('Scan cancelled')

    const directory = stack.pop()
    let entries

    try {
      entries = await fsp.readdir(directory, { withFileTypes: true })
    } catch {
      unreadableCount += 1
      continue
    }

    for (const entry of entries) {
      if (fileCount >= MAX_ENTRIES_PER_ROOT || Date.now() >= deadline) {
        truncated = true
        break
      }
      const entryPath = path.join(directory, entry.name)

      try {
        if (entry.isDirectory()) {
          folderCount += 1
          stack.push(entryPath)
        } else if (entry.isFile()) {
          const stat = await fsp.stat(entryPath)
          bytes += stat.size
          fileCount += 1
        }
      } catch {
        unreadableCount += 1
      }

      state.visited += 1
      if (state.visited % 250 === 0) await new Promise((resolve) => setImmediate(resolve))
    }
  }

  if (stack.length > 0 || fileCount >= MAX_ENTRIES_PER_ROOT || Date.now() >= deadline) {
    truncated = true
  }

  return {
    bytes,
    fileCount,
    folderCount,
    unreadableCount,
    partial: truncated
  }
}

async function measureCandidates(candidates, signal) {
  const seen = new Set()
  const state = { signal, visited: 0 }
  const results = []

  for (const candidate of candidates) {
    const normalizedRoot = path.win32.normalize(candidate.root).toLowerCase()
    if (seen.has(normalizedRoot)) continue
    seen.add(normalizedRoot)

    if (!fs.existsSync(candidate.root)) continue

    const stat = await fsp.stat(candidate.root)
    const measured = stat.isDirectory()
      ? await measureDirectory(candidate.root, state)
      : {
          bytes: stat.size,
          fileCount: 1,
          folderCount: 0,
          unreadableCount: 0,
          partial: false
        }
    results.push({
      ...candidate,
      ...measured,
      sizeGb: toGb(measured.bytes)
    })
  }

  return results
}

async function collectCleanupEntries(measurements, risks, signal) {
  const entries = []

  for (const measurement of measurements) {
    if (!measurement.cleanupCandidate || measurement.risk === 'forbidden') continue

    let children
    try {
      children = await fsp.readdir(measurement.root, { withFileTypes: true })
    } catch {
      continue
    }

    for (const child of children.slice(0, MAX_CLEANUP_ENTRIES_PER_ROOT)) {
      if (signal?.aborted) throw new Error('Scan cancelled')
      if (!child.isFile()) continue

      const childPath = path.join(measurement.root, child.name)
      try {
        const stat = await fsp.stat(childPath)
        entries.push({
          id: `${measurement.id}:${child.name}`,
          category: 'cleanup',
          name: child.name,
          root: childPath,
          type: measurement.type,
          itemKind: 'file',
          bytes: stat.size,
          sizeGb: toGb(stat.size),
          fileCount: 1,
          folderCount: 0,
          partial: false,
          what: measurement.what,
          result: measurement.result,
          risk: isTrustedCleanupCandidate(measurement, childPath, risks)
            ? 'safe'
            : classifyPath(childPath, risks)
        })
      } catch {
        // Files can disappear between directory listing and stat.
      }
    }
  }

  return entries
}

function isTrustedCleanupCandidate(measurement, targetPath, risks) {
  if (!measurement.cleanupCandidate) return false
  if (measurement.safeCleanup === true) return true
  if (!risks.safeRoots.some((root) => isSameOrInside(targetPath, root))) return false

  const insideProtectedRoot = risks.protectedRoots.some((root) => isSameOrInside(targetPath, root))
  return !insideProtectedRoot || measurement.id === 'junk-windows-temp'
}

async function addBrowserCacheCandidates(addCleanupCandidate) {
  const browserRoots = [
    ['Chrome', process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data')],
    ['Edge', process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'User Data')]
  ]

  for (const [browserName, userDataRoot] of browserRoots) {
    if (!userDataRoot || !fs.existsSync(userDataRoot)) continue

    let profiles
    try {
      profiles = await fsp.readdir(userDataRoot, { withFileTypes: true })
    } catch {
      continue
    }

    for (const profile of profiles) {
      if (!profile.isDirectory() || !/^(Default|Profile \d+)$/i.test(profile.name)) continue
      for (const cacheName of ['Cache', 'Code Cache']) {
        addCleanupCandidate({
          id: `junk-${browserName.toLowerCase()}-${profile.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${cacheName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
          name: `${browserName} ${profile.name}：${cacheName}`,
          root: path.join(userDataRoot, profile.name, cacheName),
          what: '浏览器为网页和脚本保存的临时缓存。',
          result: '网页首次打开时可能需要重新加载，登录状态和收藏夹不会因此删除。'
        })
      }
    }
  }

  const firefoxRoots = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Mozilla', 'Firefox', 'Profiles'),
    process.env.APPDATA && path.join(process.env.APPDATA, 'Mozilla', 'Firefox', 'Profiles')
  ].filter(Boolean)

  for (const profilesRoot of firefoxRoots) {
    let profiles
    try {
      profiles = await fsp.readdir(profilesRoot, { withFileTypes: true })
    } catch {
      continue
    }

    for (const profile of profiles) {
      if (!profile.isDirectory()) continue
      addCleanupCandidate({
        id: `junk-firefox-${profile.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        name: `Firefox ${profile.name}：cache2`,
        root: path.join(profilesRoot, profile.name, 'cache2'),
        what: 'Firefox 保存的网页临时缓存。',
        result: '网页首次打开时可能需要重新加载，书签和浏览记录不会因此删除。'
      })
    }
  }
}

async function addDataDriveCandidates(candidates, driveLetter) {
  if (normalizeDriveLetter(driveLetter) === 'C:') return

  const root = driveRoot(driveLetter)
  let entries
  try {
    entries = await fsp.readdir(root, { withFileTypes: true })
  } catch {
    return
  }

  const protectedNames = new Set([
    '$recycle.bin',
    'system volume information',
    'windows',
    'program files',
    'program files (x86)',
    'programdata'
  ])
  const existing = new Set(candidates.map((candidate) => path.win32.normalize(candidate.root).toLowerCase()))
  const sortedEntries = entries
    .filter((entry) => !entry.name.startsWith('$') && !protectedNames.has(entry.name.toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_DATA_ROOT_CANDIDATES)

  for (const entry of sortedEntries) {
    const entryPath = path.join(root, entry.name)
    const normalizedPath = path.win32.normalize(entryPath).toLowerCase()
    if (existing.has(normalizedPath)) continue
    existing.add(normalizedPath)

    const looksLikeApp = /app|program|software|game|steam|launcher|tool/i.test(entry.name)
    candidates.push({
      id: `data-${entry.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      category: looksLikeApp ? 'apps' : 'files',
      name: entry.name,
      root: path.normalize(entryPath),
      type: 'folder',
      what: looksLikeApp ? '数据盘中的软件或游戏目录。' : '数据盘中的普通目录。',
      result: '这里只统计占用，不提供直接删除入口。',
      cleanupCandidate: false
    })
  }
}

async function createCandidates(driveLetter) {
  const root = driveRoot(driveLetter)
  const home = os.homedir()
  const sameDrive = home.slice(0, 2).toUpperCase() === normalizeDriveLetter(driveLetter)
  const candidates = []

  function add(candidate) {
    candidates.push({ ...candidate, root: path.normalize(candidate.root) })
  }

  function addCleanupCandidate({ id, name, root: candidateRoot, what, result }) {
    if (!candidateRoot || !fs.existsSync(candidateRoot)) return
    add({
      id,
      category: 'junk',
      name,
      root: candidateRoot,
      type: 'cache',
      what,
      result,
      cleanupCandidate: true,
      safeCleanup: true
    })
  }

  add({
    id: 'system-windows', category: 'system', name: 'Windows', root: path.join(root, 'Windows'),
    type: 'folder', what: '系统运行需要的核心目录。', result: '系统目录只读，不能直接删除。'
  })
  add({
    id: 'apps-program-files', category: 'apps', name: 'Program Files', root: path.join(root, 'Program Files'),
    type: 'folder', what: '已安装软件的正式目录。', result: '请通过卸载程序清理，不要直接删除。'
  })
  add({
    id: 'apps-program-files-x86', category: 'apps', name: 'Program Files (x86)', root: path.join(root, 'Program Files (x86)'),
    type: 'folder', what: '32 位软件的安装目录。', result: '请通过卸载程序清理，不要直接删除。'
  })

  if (sameDrive) {
    for (const name of ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Videos']) {
      add({
        id: `files-${name.toLowerCase()}`, category: 'files', name, root: path.join(home, name),
        type: name === 'Videos' || name === 'Pictures' ? 'media' : 'folder',
        what: '当前用户常用文件夹中的实际内容。', result: '删除前请先确认是否仍然需要。',
        cleanupCandidate: name === 'Downloads'
      })
    }
  }

  add({
    id: 'junk-windows-temp', category: 'junk', name: 'Windows 临时文件', root: path.join(root, 'Windows', 'Temp'),
    type: 'cache', what: '系统和软件运行时留下的临时文件。', result: '正在使用的文件可能无法删除，其他文件可重新生成。',
    cleanupCandidate: true, safeCleanup: true
  })

  if (sameDrive) {
    for (const [id, name, tempRoot] of [
      ['junk-user-temp', '用户临时文件', process.env.TEMP],
      ['junk-local-temp', '应用临时文件', process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Temp')]
    ]) {
      if (!tempRoot) continue
      add({
        id, category: 'junk', name, root: tempRoot, type: 'cache',
        what: '应用运行时留下的临时文件。', result: '正在使用的文件可能无法删除，其他文件通常会重新生成。',
        cleanupCandidate: true, safeCleanup: true
      })
    }
  }

  addCleanupCandidate({
    id: 'junk-windows-update',
    name: 'Windows 更新下载缓存',
    root: path.join(root, 'Windows', 'SoftwareDistribution', 'Download'),
    what: 'Windows 更新下载过程中留下的临时安装包。',
    result: '需要更新时 Windows 会重新下载；正在使用的文件可能无法移动。'
  })

  if (sameDrive) await addBrowserCacheCandidates(addCleanupCandidate)

  await addDataDriveCandidates(candidates, driveLetter)
  return candidates
}

function getRiskRoots(driveLetter) {
  const root = driveRoot(driveLetter)
  const home = os.homedir()
  const safeRoots = [path.join(root, 'Windows', 'Temp')]
  if (home.slice(0, 2).toUpperCase() === normalizeDriveLetter(driveLetter)) {
    if (process.env.TEMP) safeRoots.push(process.env.TEMP)
    if (process.env.LOCALAPPDATA) safeRoots.push(path.join(process.env.LOCALAPPDATA, 'Temp'))
  }

  return {
    protectedRoots: [
      path.join(root, 'Windows'),
      path.join(root, 'Program Files'),
      path.join(root, 'Program Files (x86)'),
      path.join(root, 'ProgramData'),
      path.join(root, 'pagefile.sys'),
      path.join(root, 'hiberfil.sys')
    ],
    safeRoots
  }
}

function makeCategory(key, name, tone, note, measurements) {
  const categoryMeasurements = measurements.filter((measurement) => measurement.category === key)
  const bytes = categoryMeasurements.reduce((sum, item) => sum + item.bytes, 0)
  const count = categoryMeasurements.reduce((sum, item) => sum + item.fileCount, 0)

  return {
    key,
    name,
    sizeGb: toGb(bytes),
    count,
    tone,
    note,
    files: categoryMeasurements.map((item) => ({
      id: item.id,
      name: item.name,
      path: item.root,
      sizeGb: item.sizeGb,
      modified: item.partial ? '已完成部分统计' : '刚刚扫描',
      type: item.type,
      what: item.what,
      result: item.result
    }))
  }
}

async function scanDrive(letter, { signal } = {}) {
  const drive = readDriveStats(letter)
  const measurements = await measureCandidates(await createCandidates(drive.letter), signal)
  const risks = getRiskRoots(drive.letter)
  const classified = measurements.map((measurement) => ({
    ...measurement,
    risk: isTrustedCleanupCandidate(measurement, measurement.root, risks)
      ? 'safe'
      : classifyPath(measurement.root, risks)
  }))
  const cleanupEntries = await collectCleanupEntries(classified, risks, signal)

  return {
    drive,
    partial: classified.some((measurement) => measurement.partial),
    categories: [
      makeCategory('system', '系统', 'danger', '系统目录只展示，不提供删除入口。', classified),
      makeCategory('apps', '应用', 'caution', '已安装程序目录的实际占用。', classified),
      makeCategory('files', '我的文件', 'info', '当前用户常用文件夹的实际占用。', classified),
      makeCategory('junk', '临时垃圾', 'safe', '明确的临时目录占用，后续再逐项确认规则。', classified)
    ],
    cleanupGroups: buildCleanupGroups([
      ...cleanupEntries,
      ...classified.filter((measurement) => measurement.risk === 'forbidden')
    ])
  }
}

module.exports = { listDrives, scanDrive, normalizeDriveLetter }
