function cleanPath(value) {
  return String(value || '').trim().replace(/^"|"$/g, '').replace(/\//g, '\\').replace(/\\+$/, '')
}
const pathKey = value => cleanPath(value).toLowerCase()
function parentPath(value) {
  const target = cleanPath(value), end = target.lastIndexOf('\\')
  return end === 2 ? target.slice(0, 3) : end > 2 ? target.slice(0, end) : ''
}
function matchingDirectory(directory, query) {
  const target = cleanPath(directory), needle = cleanPath(query).toLowerCase()
  if (!target || !needle) return ''
  const key = pathKey(target)
  if (/^[a-z]:(?:\\|$)/i.test(needle)) return key === needle || key.startsWith(needle + '\\') ? cleanPath(query) : ''
  const start = key.indexOf(needle, /^[a-z]:\\/i.test(key) ? 3 : 0)
  if (start < 0) return ''
  const end = target.indexOf('\\', start + needle.length)
  return end < 0 ? target : target.slice(0, end)
}
const knownBytes = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
const broadRoot = value => /^[a-z]:$/i.test(value) ||
  /^[a-z]:\\(?:windows|program files(?: \(x86\))?|programdata|users|apps|tools|games|downloads?|desktop|documents)$/i.test(value) ||
  /^[a-z]:\\users\\[^\\]+(?:\\(?:downloads|desktop|documents|appdata)(?:\\(?:local|roaming|locallow))?)?$/i.test(value)

function applicationDirectory(item) {
  for (const source of [item.sizePath, item.installLocation, item.location, item.executablePath, item.path]) {
    let root = cleanPath(source)
    if (!/^[a-z]:\\/i.test(root) || /\.(?:lnk|url)$/i.test(root)) continue
    if (/\.(?:exe|com|bat|cmd|dll|ico)$/i.test(root)) root = parentPath(root)
    if (root && !broadRoot(root)) return root
  }
  return ''
}

// Group only the returned search matches. Folder totals and application sizes must not be added together.
export function groupSearchResults(items, { ascending = false, query = '' } = {}) {
  const unique = new Map()
  for (const item of items || []) {
    const key = pathKey(item.path) || `id:${item.id}`
    const previous = unique.get(key)
    if (!previous || item.kind === 'software' || previous.kind !== 'software') unique.set(key, item)
  }
  const groups = new Map(), applicationRoots = new Map()
  function getGroup(key, directory, name) {
    if (!groups.has(key)) groups.set(key, { key, path: directory, name, items: [], fileBytes: 0, files: 0, apps: 0, unknownFiles: 0, sortBytes: null })
    return groups.get(key)
  }
  function add(group, item) {
    group.items.push(item)
    if (item.kind === 'software') group.apps++
    else {
      group.files++
      if (knownBytes(item.bytes)) group.fileBytes += item.bytes
      else group.unknownFiles++
    }
    if (knownBytes(item.bytes)) group.sortBytes = Math.max(group.sortBytes ?? 0, item.bytes)
  }
  for (const item of unique.values()) {
    if (item.kind !== 'software') continue
    const applicationRoot = applicationDirectory(item)
    const root = matchingDirectory(applicationRoot || parentPath(item.path), query) || applicationRoot
    const key = root ? `directory:${pathKey(root)}` : `app:${item.id}`
    const group = getGroup(key, root, root ? cleanPath(root).split('\\').at(-1) : item.name)
    add(group, item)
    if (root) applicationRoots.set(pathKey(root), key)
  }
  const roots = [...applicationRoots.keys()].sort((a, b) => b.length - a.length)
  for (const item of unique.values()) {
    if (item.kind === 'software') continue
    const key = pathKey(item.path)
    const matchedRoot = matchingDirectory(parentPath(item.path), query)
    if (matchedRoot) {
      add(getGroup(`directory:${pathKey(matchedRoot)}`, matchedRoot, cleanPath(matchedRoot).split('\\').at(-1)), item)
      continue
    }
    const root = roots.find(root => key.startsWith(root + '\\'))
    if (root) add(groups.get(applicationRoots.get(root)), item)
    else {
      const directory = parentPath(item.path)
      add(getGroup(directory ? `directory:${pathKey(directory)}` : `file:${item.id}`, directory,
        directory ? cleanPath(directory).split('\\').at(-1) || directory : '位置未提供'), item)
    }
  }
  const compareBytes = (a, b) => {
    if (a == null) return b == null ? 0 : 1
    if (b == null) return -1
    return ascending ? a - b : b - a
  }
  for (const group of groups.values()) group.items.sort((a, b) =>
    Number(b.kind === 'software') - Number(a.kind === 'software') ||
    compareBytes(knownBytes(a.bytes) ? a.bytes : null, knownBytes(b.bytes) ? b.bytes : null) ||
    pathKey(a.path).localeCompare(pathKey(b.path)))
  return [...groups.values()].sort((a, b) => compareBytes(a.sortBytes, b.sortBytes) || a.key.localeCompare(b.key))
}
