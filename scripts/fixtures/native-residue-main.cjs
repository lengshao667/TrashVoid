const { app, shell, safeStorage } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { createApplicationUninstaller } = require('../../electron/application-uninstaller')
const { createUninstallResidueManager } = require('../../electron/uninstall-residue-manager')
const { createRecoveryStore } = require('../../electron/residue-recovery-store')
const { captureRecycleBinState, findNewRecycleItems, restoreRecycleBinItems } = require('../../electron/advanced-tools')
const output = process.env.TV_NATIVE_TEST_ROOT, phase = process.argv[2]
if (!output || !path.isAbsolute(output) || !path.basename(output).startsWith('trashvoid-native-uninstall-') || !['clean', 'restore', 'retry-conflict'].includes(phase)) throw Error('Explicit isolated test directory required')
app.setPath('userData', path.join(output, 'electron-user-data'))
app.disableHardwareAcceleration()
const exists = target => fs.lstat(target).then(() => true, error => error.code === 'ENOENT' ? false : Promise.reject(error))
app.whenReady().then(async () => {
  const started = Date.now(), trace = checkpoint => console.log(JSON.stringify({ checkpoint, elapsedMs: Date.now() - started }))
  trace('ready')
  const sample = JSON.parse(await fs.readFile(path.join(output, 'recovery-config.json'), 'utf8'))
  assert.equal(path.dirname(sample.root), output)
  assert.equal(await fs.readFile(path.join(sample.root, '.fixture-token'), 'utf8'), sample.token)
  const listRegisteredApps = async () => await exists(path.join(sample.root, 'registration.marker')) ? [sample.record] : []
  const registry = { capture: async () => [], references: async () => ({ complete: true, items: [] }),
    read: () => assert.fail('fixture has no registry residue'), remove: () => assert.fail('no registry mutations'), restore: () => assert.fail('no registry mutations') }
  const store = createRecoveryStore({ directory: () => path.join(output, 'recovery-journal'), encryption: safeStorage })
  const manager = createUninstallResidueManager({ registry, store, listRegisteredApps, listExclusions: async () => [],
    trashItem: async target => { assert.equal(path.dirname(target), sample.root); assert.ok(['engine.dll', 'engine2.dll'].includes(path.basename(target))); await shell.trashItem(target) },
    captureRecycleBinState, findNewRecycleItems, restoreRecycleBinItems })
  const checkpoint = path.join(output, 'recovery-checkpoint.json')
  if (phase === 'clean') {
    const service = createApplicationUninstaller({ listRegisteredApps, listWindowsAppxApps: async () => [], captureResidue: record => manager.capture(record),
      inspectResidue: (record, baseline, owner, options) => manager.preview(record, baseline, owner, options) })
    trace('prepare')
    const preview = await service.prepare(sample.record, 1)
    trace('execute')
    const initial = await service.execute(preview.token, 1)
    let job = initial
    while (job.state === 'running') { await new Promise(resolve => setTimeout(resolve, 25)); job = await service.status(job.id, 1) }
    assert.equal(job.state, 'removed')
    trace('remainder')
    const residue = await service.remainder(job.id, 1)
    const items = residue.items.filter(item => ['engine.dll', 'engine2.dll'].includes(item.name))
    if (items.length !== 2 || !items.every(item => item.selectable)) {
      throw new Error('Fixture residue was not selectable: ' + JSON.stringify({ warnings: residue.warnings, blocked: job.message,
        baselineBlocked: job.baseline?.blocked, rootStamp: job.baseline?.tree?.rootStamp, partial: job.baseline?.tree?.partial,
        files: residue.items.map(item => ({ name: item.name, selectable: item.selectable, reason: item.reason })) }))
    }
    assert.equal(residue.items.find(item => item.name === 'settings.json').selectable, false)
    trace('clean')
    const result = await manager.clean(residue.token, items.map(item => item.id), 1)
    trace('clean-finished')
    assert.equal(result.cleaned, 2)
    assert.equal(await exists(path.join(sample.root, 'engine.dll')), false)
    assert.equal(await exists(path.join(sample.root, 'engine2.dll')), false)
    const journal = await store.read(result.backupId)
    assert.ok(journal.items.every(item => item.recycleItem && item.hash))
    const stored = await fs.readFile(path.join(output, 'recovery-journal', result.backupId + '.json'), 'utf8')
    assert.equal(stored.includes(sample.root), false, 'recovery journal uses actual OS encryption')
    await fs.writeFile(checkpoint, JSON.stringify({ id: result.backupId }))
    await fs.writeFile(path.join(sample.root, 'engine2.dll'), 'new replacement must survive')
    console.log(JSON.stringify({ phase, cleaned: result.cleaned, encrypted: true }))
  } else {
    const saved = JSON.parse(await fs.readFile(checkpoint, 'utf8'))
    if (phase === 'retry-conflict') {
      assert.equal(await fs.readFile(path.join(sample.root, 'engine2.dll'), 'utf8'), 'new replacement must survive')
      await fs.rename(path.join(sample.root, 'engine2.dll'), path.join(sample.root, 'kept-new-replacement.txt'))
    }
    const result = await manager.restore(saved.id)
    assert.equal(result.restored, 1)
    if (phase === 'restore') {
      assert.equal(result.skipped, 1)
      assert.equal(await fs.readFile(path.join(sample.root, 'engine.dll'), 'utf8'), 'test residual engine A')
      assert.equal(await fs.readFile(path.join(sample.root, 'engine2.dll'), 'utf8'), 'new replacement must survive')
    } else {
      assert.equal(await fs.readFile(path.join(sample.root, 'engine2.dll'), 'utf8'), 'test residual engine B')
      assert.equal((await manager.history()).records[0].pending, 0)
    }
    assert.equal(await fs.readFile(path.join(sample.root, 'settings.json'), 'utf8'), '{"keep":"personal fixture settings"}')
    console.log(JSON.stringify({ phase, restored: result.restored, skipped: result.skipped, settingsHash: createHash('sha256').update(await fs.readFile(path.join(sample.root, 'settings.json'))).digest('hex') }))
  }
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
