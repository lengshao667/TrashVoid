const path = require('node:path').win32
const { publicIdentityText } = require('./ai-privacy')
const { isSystemContentPath } = require('./system-content')

// A synchronous lookup table answering one question only: "which application installed on
// this machine owns this directory?"
//
// Deliberately narrow by design:
// - It is built from this machine's own installation records, never from guesses about a name.
// - It returns an owner name at most. It never produces a `kind`, a `preserve` flag, a cleanup
//   route or a confidence value, because the recognition layer must not be able to change
//   deletion permission. Permission stays with file-action-policy.js.
// - Positions that are containers rather than a single product (Program Files, the user
//   profile, Desktop, AppData roots, Steam library roots) are rejected so that a launcher
//   cannot claim every folder underneath it.

const MAX_LOCATIONS = 4000
const MAX_OWNER_NAME_LENGTH = 40
const MAX_LOCATIONS_PER_ENTRY = 8

const GENERIC_LOCATION = new RegExp([
  '^program files(?: \\(x86\\))?$',
  '^program files(?: \\(x86\\))?\\\\common files$',
  '^programdata$',
  '^windows$',
  '^users$',
  '^users\\\\[^\\\\]+$',
  '^users\\\\[^\\\\]+\\\\(?:desktop|documents|downloads?|music|pictures|videos)$',
  '^users\\\\[^\\\\]+\\\\appdata$',
  '^users\\\\[^\\\\]+\\\\appdata\\\\(?:local|locallow|roaming)$',
  '^users\\\\[^\\\\]+\\\\appdata\\\\(?:local|locallow|roaming)\\\\programs$',
  // A Steam library root belongs to the platform, not to any one game.
  '(?:^|\\\\)steamapps(?:\\\\common)?$',
  '(?:^|\\\\)steamlibrary$',
  '^(?:temp|tmp|downloads?|desktop|documents|games?|tools|apps|programs?|software|installers?|setup)$',
  '^(?:游戏|软件|工具|程序|应用|下载|桌面|文档|安装包)$'
].join('|'), 'i')

const PROGRAM_FILE = /\.(?:exe|com|bat|cmd|lnk|ico|dll|msi|msix|appx)(?:,-?\d+)?$/i

function normalizeDirectory(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim().replace(/^"(.*)"$/, '$1')
  if (!/^[a-z]:\\/i.test(trimmed)) return ''
  const normalized = path.normalize(trimmed).replace(/\\+$/, '')
  if (normalized.length <= 3) return ''
  return normalized.toLowerCase()
}

function isSpecificLocation(directory) {
  if (!directory) return false
  return !GENERIC_LOCATION.test(directory.slice(3)) && !isSystemContentPath(directory)
}

function directoryOf(value) {
  const raw = typeof value === 'string' ? value.trim().replace(/^"(.*)"$/, '$1') : ''
  if (!/^[a-z]:\\/i.test(raw)) return ''
  return normalizeDirectory(PROGRAM_FILE.test(raw) ? path.dirname(raw) : raw)
}

// Registry display names often carry a version or build tail and occasionally a full
// sentence. The owner name is shown inside a user-facing sentence, so drop a trailing
// version token and refuse anything still too long to read.
function cleanOwnerName(value) {
  const name = String(value || '').replace(/\s+/g, ' ').trim()
  if (!name || !publicIdentityText(name)) return ''
  const withoutVersion = name.replace(/\s*[-–—(]\s*v?\d+(?:[.\d]*)(?:[-\w.]*)?\s*\)?\s*$/i, '').trim()
  const result = withoutVersion || name
  if (result.length < 2 || result.length > MAX_OWNER_NAME_LENGTH) return ''
  if (!/[\p{L}\p{N}]/u.test(result)) return ''
  return result
}

function locationsForEntry(entry) {
  if (!entry || entry.systemComponent || entry.identityVerified !== true ||
      (entry.source && !['installed-registry', 'appx'].includes(entry.source))) return []
  const name = cleanOwnerName(entry.name || entry.productName)
  if (!name) return []
  const roots = [entry.installLocation, entry.location].map(directoryOf).filter(isSpecificLocation)
  // Icon and size locations can be shared; they are not installation ownership evidence.
  const directories = roots.length ? roots : [entry.executablePath, entry.path].map(directoryOf).filter(isSpecificLocation)
  return [...new Set(directories)].slice(0, MAX_LOCATIONS_PER_ENTRY).map(directory => ({ directory, name }))
}

// Turns an installed-app snapshot into a plain, transferable list. The capacity scan runs in
// a worker thread, which has its own module state, so the list is exported to be passed along
// with its worker data instead of being rebuilt from scratch there.
function buildInstalledSoftwareLocations(entries) {
  const byDirectory = new Map()
  let limitReached = false
  for (const entry of Array.isArray(entries) ? entries : []) {
    for (const location of locationsForEntry(entry)) {
      const existing = byDirectory.get(location.directory)
      if (!existing && byDirectory.size >= MAX_LOCATIONS) { limitReached = true; continue }
      if (existing) {
        const names = [...new Set([...(existing.names || [existing.name]), location.name])].sort()
        if (names.length > 1) byDirectory.set(location.directory, { directory: location.directory, name: '', names, ambiguous: true })
      } else byDirectory.set(location.directory, location)
    }
  }
  const locations = [...byDirectory.values()]
    .sort((a, b) => a.directory.localeCompare(b.directory))
  return { locations, limitReached }
}

let index = new Map()

function setInstalledSoftwareLocations(locations) {
  const next = new Map()
  for (const item of Array.isArray(locations) ? locations : []) {
    const directory = normalizeDirectory(item?.directory)
    const name = cleanOwnerName(item?.name)
    if (!isSpecificLocation(directory)) continue
    if (item?.ambiguous === true) {
      const names = [...new Set((item.names || []).map(cleanOwnerName).filter(Boolean))]
      if (names.length > 1) next.set(directory, { name: '', names, ambiguous: true })
    } else if (name) next.set(directory, { name })
  }
  index = next
  return index.size
}

function clearInstalledSoftwareIndex() {
  index = new Map()
}

function installedSoftwareLocationCount() {
  return index.size
}
function installedSoftwareLocations() {
  return [...index].map(([directory, value]) => ({ directory, ...value, ...(value.names ? { names: [...value.names] } : {}) }))
}

// Walks up from the given directory so the most specific known location always wins, and
// stops before a drive root can match anything.
function lookupInstalledSoftwareOwner(targetPath) {
  if (!index.size) return null
  let current = normalizeDirectory(targetPath)
  while (current) {
    const hit = index.get(current)
    if (hit) return { ...hit, directory: current, evidence: hit.ambiguous
      ? '本机安装记录：多个软件登记了这个共享目录，不能确定唯一归属'
      : `本机安装记录：该目录登记给${hit.name}` }
    const separator = current.lastIndexOf('\\')
    if (separator <= 2) break
    current = current.slice(0, separator)
  }
  return null
}

function createInstalledSoftwareIndex({ inventory }) {
  let locations = []
  let appliedRevision = -1
  let appliedPhase = ''
  let pending = null
  let generation = 0

  function apply(snapshot) {
    if (!snapshot || snapshot.revision !== inventory.revision()) return locations
    if (appliedRevision === snapshot.revision && appliedPhase === 'complete' && snapshot.phase !== 'complete') return locations
    const built = buildInstalledSoftwareLocations(snapshot.items)
    locations = built.locations
    appliedRevision = snapshot.revision
    appliedPhase = snapshot.phase
    setInstalledSoftwareLocations(locations)
    return locations
  }
  function invalidate() {
    generation++
    locations = []
    appliedRevision = -1
    appliedPhase = ''
    pending = null
    clearInstalledSoftwareIndex()
  }
  function ensure() {
    const revision = inventory.revision()
    if (appliedRevision === revision) return Promise.resolve(locations)
    if (pending?.revision === revision) return pending.promise
    if (appliedRevision !== -1) invalidate()
    const startedGeneration = generation
    const request = { revision }
    request.promise = Promise.resolve().then(() => inventory.basic()).then(snapshot => {
      if (startedGeneration !== generation) return ensure()
      if (snapshot.revision !== inventory.revision()) return ensure()
      return apply(snapshot)
    }).catch(() => []).finally(() => { if (pending === request) pending = null })
    pending = request
    return request.promise
  }
  return { apply, ensure, invalidate }
}

module.exports = {
  createInstalledSoftwareIndex,
  buildInstalledSoftwareLocations,
  clearInstalledSoftwareIndex,
  installedSoftwareLocationCount,
  installedSoftwareLocations,
  lookupInstalledSoftwareOwner,
  setInstalledSoftwareLocations
}
