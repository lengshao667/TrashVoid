const STEAM_CACHE_LAYOUTS = {
  'steam-web-cache': { relativeRoot: 'Steam\\htmlcache\\Default\\Cache\\Cache_Data', kind: 'browser-cache' },
  'steam-code-cache': { relativeRoot: 'Steam\\htmlcache\\Default\\Code Cache', kind: 'browser-code-cache' },
  'steam-gpu-cache': { relativeRoot: 'Steam\\htmlcache\\Default\\GPUCache', kind: 'browser-gpu-cache' }
}
// Recognise a supported layout, not arbitrary files in a directory called Cache.
function cacheFileLayoutAllows(layout, relativePath) {
  if (layout == null) return true
  const parts = String(relativePath).split(/[\\/]/)
  if (layout === 'steam-web-cache' || layout === 'steam-gpu-cache') return parts.length === 1 && /^(?:index|data_[0-3]|f_[a-f0-9]{6})$/i.test(parts[0])
  if (layout === 'steam-code-cache') {
    if (!/^(js|wasm)$/i.test(parts[0])) return false
    return parts.length === 2 && /^(?:index|[a-f0-9]{16}_[0-2s])$/i.test(parts[1])
      || parts.length === 3 && parts[1] === 'index-dir' && parts[2] === 'the-real-index'
  }
  if (layout === 'npm-cacache') {
    const relative = parts.join('/')
    return /^index-v5\/[a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]{60}$/i.test(relative)
      || /^content-v2\/sha512\/[a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]{124}$/i.test(relative)
      || /^content-v2\/sha1\/[a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]{36}$/i.test(relative)
  }
  if (layout !== 'pip-http-v2') return false
  if (parts.length !== 6 || parts.slice(0, 5).some(part => !/^[a-f0-9]$/i.test(part))) return false
  const name = parts[5]
  return /^[a-f0-9]{56}(?:\.body)?$/i.test(name) && name.slice(0, 5).toLowerCase() === parts.slice(0, 5).join('').toLowerCase()
}
module.exports = { cacheFileLayoutAllows, STEAM_CACHE_LAYOUTS }
