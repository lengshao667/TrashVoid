const LOCAL_PATH = /[a-z]:[\\/]|\\\\|file:\/\//i

function publicIdentityText(value, maximum = 180) {
  const text = String(value || '').replace(/[\r\n\0]/g, ' ').trim()
  return LOCAL_PATH.test(text) ? '' : text.slice(0, maximum)
}

// Apply at the payload boundary as well as at individual fields: registry metadata and
// future explanation fields must not become a back door around pathShape redaction.
function redactFeaturePaths(value) {
  if (Array.isArray(value)) return value.map(redactFeaturePaths)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactFeaturePaths(item)]))
  if (typeof value !== 'string') return value
  return value.replace(/(?:[a-z]:[\\/]|\\\\|file:\/\/)[^\r\n，。；<>"']*/gi, '<本机路径>')
}

module.exports = { publicIdentityText, redactFeaturePaths }
