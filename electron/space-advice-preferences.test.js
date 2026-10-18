const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { advicePreferenceKey, createAdvicePreferenceStore } = require('./space-advice-preferences')
const { buildSpaceAdvice, publicSpaceAdvice, createAdviceCollector } = require('./space-advisor')
const MB = 1024 ** 2
const file = (target, bytes = 800 * MB) => ({ id: target, name: path.win32.basename(target), path: target, itemType: 'file', bytes, mtimeMs: 1000 })

test('Protected, app-owned and kept files do not displace useful candidates, but remain in the largest-files inventory', () => {
  const kept = file('D:\\Downloads\\keep.mp4', 900 * MB)
  const collector = createAdviceCollector({ largeLimit: 1, installerLimit: 1, reviewLimit: 2,
    actionContext: { apps: [{ location: 'D:\\Game' }], exclusions: [] }, keptKeys: [advicePreferenceKey(kept)] })
  for (let i = 0; i < 12; i++) collector.record('C:\\Windows\\Installer\\' + i + '.msi', { size: (2000 + i) * MB, mtimeMs: 1 })
  collector.record('D:\\Game\\large.mp4', { size: 1600 * MB, mtimeMs: 1 })
  collector.record(kept.path, { size: kept.bytes, mtimeMs: 1 })
  collector.record('D:\\Downloads\\useful.mp4', { size: 600 * MB, mtimeMs: 1 })
  assert.ok(collector.values().some(row => row.name === 'useful.mp4'))
  assert.ok(!collector.values().some(row => row.name === 'keep.mp4'))
  assert.equal(collector.largestFiles()[0].name, '11.msi')
  assert.equal(collector.stats().observedFiles, 15)
})

test('Public advice hides blocked contents, explains evidence, keeps uncertainty and avoids totals promised as savings', () => {
  const advice = buildSpaceAdvice({ drive: 'C:', now: 30 * 86400000,
    candidates: [file('C:\\Windows\\Installer\\blocked.msi'), file('C:\\Users\\u\\Downloads\\old-setup.exe'), file('C:\\Users\\u\\Downloads\\movie.mp4')],
    apps: [
      { id: 'app', name: 'Editor', location: 'C:\\Apps\\Editor', bytes: 900 * MB, installed: '20250101' },
      { id: 'runtime', name: 'Microsoft Visual C++ Redistributable', location: 'C:\\Apps\\Runtime', bytes: 800 * MB },
      { id: 'wemeet', name: 'WeMeet', location: 'C:\\Windows\\WeMeet', bytes: 500 * MB, purposeCategory: 'system-component' },
      { id: 'unknown', name: 'Unknown size', location: 'C:\\Apps\\Unknown' },
      { id: 'small', name: 'Small', location: 'C:\\Apps\\Small', bytes: 100 * MB }
    ] })
  const visible = publicSpaceAdvice(advice)
  assert.ok(!visible.groups.some(group => ['review', 'forbidden'].includes(group.key)))
  const rows = visible.groups.flatMap(group => group.items)
  assert.ok(!rows.some(item => ['blocked.msi', 'Microsoft Visual C++ Redistributable', 'Unknown size', 'Small'].includes(item.name)))
  assert.equal(rows.find(row => row.name === 'WeMeet').action, 'uninstall', 'a broad purpose label or Windows parent is not proof of a system dependency')
  const app = rows.find(row => row.name === 'Editor')
  assert.match(app.activityHint, /使用情况未知.*安装记录日期.*随更新或修复改变/)
  assert.match(app.recommendation, /只有你确定不用/)
  assert.match(rows.find(row => row.name === 'movie.mp4').activityHint, /不代表最后使用时间/)
  assert.match(rows.find(row => row.name === 'movie.mp4').recommendation, /下载或桌面目录.*先预览.*确认/)
  assert.ok(rows.every(row => row.recommendation && row.impact && row.preferenceKey))
  assert.match(visible.candidateNotice, /不能当作实际可释放总量/)
  const blocked = publicSpaceAdvice(buildSpaceAdvice({ candidates: [file('D:\\Downloads\\movie.mp4')], preferenceError: 'cannot read keeps' }))
  assert.deepEqual(blocked.groups, [])
})

test('Keep preferences persist, distinguish paths and apps, serialize edits and support restoring recommendations', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-advice-kept-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  const one = file('D:\\Downloads\\same.mp4'), two = file('C:\\Downloads\\same.mp4')
  const app = { id: 'registered-id', name: 'Editor', path: 'C:\\Apps\\Editor', itemType: 'app' }
  const store = createAdvicePreferenceStore(directory)
  await Promise.all([store.keep(one), store.keep(two), store.keep(app)])
  assert.equal((await createAdvicePreferenceStore(directory).list()).length, 3)
  assert.equal(advicePreferenceKey({ ...app, name: 'Editor 2', path: 'C:\\Apps\\Editor2' }), advicePreferenceKey(app))
  assert.notEqual(advicePreferenceKey({ ...app, id: 'second-install' }), advicePreferenceKey(app))
  assert.notEqual(advicePreferenceKey(one), advicePreferenceKey(two))
  assert.equal(advicePreferenceKey({ ...one, path: 'd:/downloads/SAME.mp4' }), advicePreferenceKey(one))
  await store.restore(advicePreferenceKey(one))
  assert.equal((await store.list()).length, 2)
  assert.ok((await store.list()).some(item => item.key === advicePreferenceKey(two)))
  await assert.rejects(store.restore('../bad'), /无效/)
  const filename = path.join(directory, 'space-advice-kept.json')
  await fs.writeFile(filename, 'broken-json')
  await assert.rejects(store.keep(one), /原记录没有修改/)
  assert.equal(await fs.readFile(filename, 'utf8'), 'broken-json')
})
