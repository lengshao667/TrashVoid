const crypto = require('node:crypto')
const path = require('node:path')
const { fileIdentity } = require('./file-operation-guard')

function normalized(target) {
  return path.resolve(String(target ?? '')).replace(/[\\/]+$/, '').toLowerCase()
}

function candidateId(target) {
  return 'space-' + crypto.createHash('sha256').update(normalized(target)).digest('hex').slice(0, 24)
}

// Keeps the largest files seen during a capacity walk. The large-file view
// depends on this candidate shape and these ids.
function keepLargest(rows, candidate, limit) {
  if (limit < 1 || !candidate || candidate.bytes < 0) return
  if (rows.length < limit) {
    rows.push(candidate)
    rows.sort((a, b) => a.bytes - b.bytes || a.path.localeCompare(b.path))
    return
  }
  if (candidate.bytes <= rows[0].bytes) return
  rows[0] = candidate
  rows.sort((a, b) => a.bytes - b.bytes || a.path.localeCompare(b.path))
}

function createCandidateCollector({ topLimit = 50 } = {}) {
  const largest = []
  let observedFiles = 0
  const canEnter = bytes => topLimit > 0 && (largest.length < topLimit || bytes > largest[0].bytes)
  function consider(bytes) {
    observedFiles++
    return canEnter(bytes)
  }
  function addCandidate(target, stat, bytes) {
    const candidate = {
      id: candidateId(target),
      name: path.basename(target),
      path: path.normalize(target),
      bytes,
      mtimeMs: Math.max(0, Number(stat?.mtimeMs) || 0),
      ...(stat?.ino != null ? { fileIdentity: fileIdentity(stat) } : {}),
      extension: path.extname(target).toLowerCase()
    }
    keepLargest(largest, candidate, topLimit)
  }
  return {
    record(target, stat, loadDetails) {
      const bytes = Math.max(0, Number(stat?.size) || 0)
      if (!consider(bytes)) return
      if (loadDetails) stat = { ...stat, ...loadDetails() }
      addCandidate(target, stat, bytes)
    },
    recordLazy(name, size, loadCandidate) {
      const bytes = Math.max(0, Number(size) || 0)
      if (!consider(bytes)) return
      const candidate = loadCandidate()
      addCandidate(candidate.target, candidate.stat, bytes)
    },
    largestFiles() { return [...largest].sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path)) },
    stats() { return { observedFiles, topLimit } }
  }
}

module.exports = { createCandidateCollector }
