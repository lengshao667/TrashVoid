const path = require('node:path')
const { readIdentityMetadata, safeMetadataPath } = require('./identity-metadata')

// Only known public projects may turn local package names into automatic web queries.
const PUBLIC_PACKAGES = new Map([
  ['vite', { repository: 'vitejs/vite', domain: 'vite.dev' }],
  ['rollup', { repository: 'rollup/rollup', domain: 'rollupjs.org' }],
  ['jiti', { repository: 'unjs/jiti' }],
  ['magic-string', { repository: 'rich-harris/magic-string' }],
  ['typescript', { repository: 'microsoft/typescript', domain: 'typescriptlang.org' }]
])

function nearestPackageRoot(target) {
  let directory = path.dirname(target)
  for (let level = 0; level < 8; level++, directory = path.dirname(directory)) {
    const parent = path.dirname(directory)
    if (parent === directory) break
    if (path.basename(parent).toLowerCase() === 'node_modules') return { directory, name: path.basename(directory) }
    if (path.basename(parent).startsWith('@') && path.basename(path.dirname(parent)).toLowerCase() === 'node_modules') {
      return { directory, name: path.basename(parent) + '/' + path.basename(directory) }
    }
  }
  return null
}

function exactExport(value, relative, depth = 0) {
  if (typeof value === 'string') return value === relative
  return depth < 5 && value && typeof value === 'object' &&
    Object.values(value).slice(0, 80).some(branch => exactExport(branch, relative, depth + 1))
}

function repositorySlug(repository) {
  const url = typeof repository === 'string' ? repository : repository?.url
  return /^(?:git\+)?https:\/\/github\.com\/([a-z0-9_.-]+\/[a-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(url || '')?.[1].toLowerCase() ||
    /^([a-z0-9_.-]+\/[a-z0-9_.-]+)$/i.exec(url || '')?.[1].toLowerCase()
}

async function packageEvidence(target) {
  if (!/\.(?:[cm]?js|[cm]?ts)$/i.test(target)) return null
  const root = nearestPackageRoot(target)
  if (!root || !/^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i.test(root.name)) return null
  if (!await safeMetadataPath(target).catch(() => false)) return null
  const relative = './' + path.relative(root.directory, target).split(path.sep).join('/')
  return readIdentityMetadata(path.join(root.directory, 'package.json'), buffer => {
    const manifest = JSON.parse(buffer.toString('utf8'))
    if (manifest?.name !== root.name) return null
    const exports = manifest.exports
    const entries = exports && typeof exports === 'object' && Object.keys(exports).some(key => key.startsWith('.'))
      ? Object.entries(exports).slice(0, 256) : [['.', exports || manifest.main]]
    const entry = entries.find(([key, value]) => /^(?:\.|\.\/[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*)$/i.test(key) &&
      exactExport(value, relative))?.[0]
    if (!entry) return null
    const known = PUBLIC_PACKAGES.get(manifest.name)
    const publicProject = manifest.private !== true && known && known.repository === repositorySlug(manifest.repository)
      ? known : null
    return { name: manifest.name, entry: manifest.name + (entry === '.' ? '' : entry.slice(1)),
      subpath: entry === '.' ? '' : entry.slice(2), publicProject }
  }, { cacheTag: 'deep-export:' + relative })
}

async function archiveEvidence(target) {
  if (!/\.(?:tgz|tar\.gz)$/i.test(target)) return null
  return readIdentityMetadata(target, compressed => {
    const tar = require('node:zlib').gunzipSync(compressed, { maxOutputLength: 8 * 1024 * 1024 })
    let manifest
    for (let offset = 0; offset + 512 <= tar.length;) {
      const header = tar.subarray(offset, offset + 512)
      if (!header[0]) break
      const sizeField = header.toString('ascii', 124, 136).replace(/\0/g, '').trim()
      if (!/^[0-7]+$/.test(sizeField)) return null
      const size = parseInt(sizeField, 8), start = offset + 512
      if (size > tar.length - start) return null
      const name = header.toString('utf8', 0, 100).split('\0')[0]
      if (name === 'package/package.json' && [0, 48].includes(header[156]) && !header[345]) {
        if (manifest || size > 64 * 1024) return null
        manifest = JSON.parse(tar.toString('utf8', start, start + size))
      }
      offset = start + Math.ceil(size / 512) * 512
    }
    if (!manifest || typeof manifest.name !== 'string' || !/^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/.test(manifest.name) ||
        typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][a-z0-9.-]+)?$/i.test(manifest.version)) return null
    const known = PUBLIC_PACKAGES.get(manifest.name)
    return {
      name: manifest.name, version: manifest.version, archive: true,
      publicRegistry: manifest.private !== true && !!known && known.repository === repositorySlug(manifest.repository),
      integrity: 'sha512-' + require('node:crypto').createHash('sha512').update(compressed).digest('base64'),
      localOwner: '包内清单声明为 ' + manifest.name + ' ' + manifest.version + '，发布来源尚未核实',
      localFormat: 'GZIP 压缩的 TAR 软件包', expectedFormat: 'archive'
    }
  }, { maxBytes: 2 * 1024 * 1024, cacheTag: 'deep-npm-archive' })
}

async function publishedArchive(info, signal) {
  if (!info?.publicRegistry) return null
  const url = 'https://registry.npmjs.org/' + encodeURIComponent(info.name) + '/' + encodeURIComponent(info.version)
  try {
    const res = await fetch(url, { redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) })
    if (!res.ok) { await res.body?.cancel(); return null }
    const chunks = []
    let size = 0
    for await (const chunk of res.body) {
      size += chunk.length
      if (size > 128 * 1024) return null
      chunks.push(Buffer.from(chunk))
    }
    const release = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (release.name !== info.name || release.version !== info.version || release.dist?.integrity !== info.integrity) return null
    return { title: info.name + ' ' + info.version, url, domain: 'registry.npmjs.org', relevant: true }
  } catch { return null }
}

module.exports = { packageEvidence, archiveEvidence, publishedArchive }
