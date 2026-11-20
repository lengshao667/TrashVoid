// Real recycle-bin host for the audit cleanup E2E. No window and no mocks: the
// audit runs against a throwaway cache folder and every child goes through
// shell.trashItem, i.e. the actual Windows recycle bin. The operation gate is
// acquired exactly like main.js does for a protected channel, and trashItem
// asserts the hold on every move, so a channel that is not wired into
// FILE_MUTATION_CHANNELS fails here instead of silently counting failures.
const path = require('node:path')
const fsp = require('node:fs/promises')
const { app, shell } = require('electron')

const cache = process.env.TV_E2E_CACHE
const reportFile = process.env.TV_E2E_REPORT

app.whenReady().then(async () => {
  const { auditCleanup } = require('../../electron/audit-cleanup')
  const { FILE_MUTATION_CHANNELS, createFileOperationGate } = require('../../electron/file-operation-lock')
  const report = {
    channelRegistered: FILE_MUTATION_CHANNELS.has('trashvoid:audit-cleanup'),
    trashed: [],
    error: null,
    result: null
  }
  try {
    const gate = createFileOperationGate({ directory: path.dirname(reportFile), filename: 'tv-audit.lock' })
    const candidate = { id: 'e2e-cache', root: cache, ruleId: 'fixture.e2e', ruleLabel: '测试缓存', type: 'cache',
      ruleRisk: 'safe', safeCleanup: true, cleanupOperation: 'delete-children' }
    const stored = await require('./audit-snapshot.cjs').fixtureSnapshot([
      { candidate, files: (await fsp.readdir(cache)).map(name => path.join(cache, name)) }
    ])
    const result = await gate.run(() => auditCleanup({
      ids: ['e2e-cache'],
      stored,
      candidates: [candidate],
      listExclusions: async () => [],
      trashItem: async (child) => {
        gate.assertHeld()
        report.trashed.push(child)
        return shell.trashItem(child)
      }
    }))
    report.result = { count: result.count, bytes: result.bytes, failed: result.failed, errors: result.errors }
  } catch (error) {
    report.error = error?.message || String(error)
  }
  await fsp.writeFile(reportFile, JSON.stringify(report), 'utf8').catch(() => {})
  app.exit(report.error ? 1 : 0)
})
