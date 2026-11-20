const fs = require('node:fs/promises')
const { fileIdentity, statTimeMs } = require('../../electron/file-operation-guard')

async function fixtureSnapshot(groups) {
  const stored = { version: 2, token: 'isolated-audit-token', items: [], entries: [] }
  for (const { candidate, files } of groups) {
    stored.items.push({ id: candidate.id, path: candidate.root, ruleId: candidate.ruleId, safe: true })
    for (const file of files) {
      const stat = await fs.lstat(file, { bigint: true })
      stored.entries.push({ auditId: candidate.id, id: `${candidate.id}:${file}`, path: file,
        ruleId: candidate.ruleId, ruleRoot: candidate.root, risk: 'safe', bytes: Number(stat.size),
        mtimeMs: statTimeMs(stat), fileIdentity: fileIdentity(stat), explanationKind: 'temporary-file' })
    }
  }
  return stored
}
module.exports = { fixtureSnapshot }
