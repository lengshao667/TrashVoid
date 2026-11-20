const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const { openMonitorDatabase, beginSnapshot, finishSnapshot, stateOf } = require('./disk-monitor-store')

async function strategies() {
  const filename = path.join(__dirname, 'disk-monitor-store.js'), source = (await fs.readFile(filename, 'utf8')).replace(/\r\n/g, '\n')
  const marker = 'const sparse = selectSparseMatches(db, signal, isCancelled)'
  assert.ok(source.includes(marker))
  return [false, true].map(value => {
    const instance = new Module(filename, module); instance.filename = filename; instance.paths = Module._nodeModulePaths(__dirname)
    instance._compile(source.replace(marker, `const sparse = ${value}`), filename)
    return instance.exports.finishSnapshot
  }).concat(finishSnapshot)
}

test('Both comparison strategies preserve identity, replacement, rename, disappearance and uncertain coverage', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-adaptive-')), root = path.join(base, 'data')
  await fs.mkdir(root)
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-monitor-adaptive-')); await fs.rm(base, { recursive: true, force: true }) })
  const uncertain = path.join(root, 'uncertain'), at = Date.now() - 20000
  const rounds = [
    [['a', 10, 'A'], ['b', 20, 'B'], ['gone', 30, 'C'], ['replace', 40, 'D'], ['uncertain/kept', 50, 'E'], ['zero', 0, 'Z']],
    [['b', 14, 'A'], ['a', 20, 'B'], ['replace', 45, 'D-new'], ['new', 60, 'N'], ['zero', 0, 'Z']],
    [['b', 15, 'A'], ['a', 20, 'B'], ['replace', 45, 'D-new'], ['new', 60, 'N'], ['uncertain/kept', 55, 'E'], ['zero', 0, 'Z']]
  ]
  const output = []
  for (const [mode, finish] of (await strategies()).entries()) {
    const filename = path.join(base, `monitor-${mode}.sqlite`)
    const completed = []
    for (let round = 0; round < rounds.length; round++) {
      const db = openMonitorDatabase(filename)
      try {
        const put = beginSnapshot(db)
        for (const [name, bytes, identity] of rounds[round]) put(path.join(root, name), bytes, identity)
        completed.push(finish(db, { root, rootIdentity: 'drive-fixture', at: at + round * 1000, usedBytes: 1000 + round, uncertain: round === 1 ? [uncertain] : [] }))
      } finally { db.close() }
    }
    const db = openMonitorDatabase(filename, { readOnly: true })
    try {
      const read = sql => db.prepare(sql).all().map(row => ({ ...row }))
      output.push({ completed, state: stateOf(db),
        files: read('SELECT files.key,f.path,files.name,files.bytes FROM files JOIN folders f ON f.id=files.folder ORDER BY files.key'),
        checks: read('SELECT * FROM checks ORDER BY id'), events: read('SELECT * FROM events ORDER BY id') })
    } finally { db.close() }
  }
  assert.deepEqual(output[1], output[0]); assert.deepEqual(output[2], output[0])
  const events = output[2].events
  assert.equal(events.some(row => row.path === path.join(root, 'uncertain', 'kept') && row.present_after === 0), false)
  assert.ok(events.some(row => row.path === path.join(root, 'replace') && row.before_bytes === 40 && row.after_bytes === 45))
  assert.ok(events.some(row => row.path === path.join(root, 'gone') && row.present_after === 0))
})

test('Comparison strategies agree across mixed seeded changes and duplicate identities', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-adaptive-random-')), implementations = await strategies(), at = Date.now() - 30000
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-monitor-adaptive-random-')); await fs.rm(base, { recursive: true, force: true }) })
  for (let seed = 1; seed <= 8; seed++) {
    const root = path.join(base, `root-${seed}`), uncertain = path.join(root, 'folder-2')
    await fs.mkdir(root)
    const baseline = Array.from({ length: 48 }, (_, i) => [`folder-${i % 4}/file-${i}`, i * 7, `identity-${i}`])
    let state = seed
    const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state }
    const changes = round => {
      const result = []
      for (let i = 0; i < baseline.length; i++) {
        const [name, bytes, identity] = baseline[i], choice = random() % 6
        if (choice === 0) continue
        result.push([choice === 1 ? `folder-${i % 4}/renamed-${round}-${i}` : name,
          choice === 2 ? Math.max(0, bytes - 3) : choice === 3 ? bytes + 5 : bytes,
          choice === 4 ? `replacement-${round}-${i}` : identity])
      }
      result.push([`folder-1/new-${round}`, 99, `new-identity-${round}`])
      if (result.length) result.push([`folder-3/hardlink-${round}`, result[0][1], result[0][2]])
      return result
    }
    const rounds = [baseline, changes(1), changes(2)], results = []
    for (const [mode, finish] of implementations.entries()) {
      const filename = path.join(base, `random-${seed}-${mode}.sqlite`)
      for (let round = 0; round < rounds.length; round++) {
        const db = openMonitorDatabase(filename)
        try {
          const put = beginSnapshot(db)
          for (const [name, bytes, identity] of rounds[round]) put(path.join(root, name), bytes, identity)
          try { finish(db, { root, rootIdentity: 'fixture', at: at + round * 1000, uncertain: round === 1 ? [uncertain] : [] }) }
          catch (error) { throw Error(`seed=${seed} mode=${mode} round=${round}: ${error.message}`, { cause: error }) }
        } finally { db.close() }
      }
      const db = openMonitorDatabase(filename, { readOnly: true })
      try {
        const read = sql => db.prepare(sql).all().map(row => ({ ...row }))
        results.push({ state: stateOf(db), files: read('SELECT * FROM files ORDER BY key'), checks: read('SELECT * FROM checks ORDER BY id'), events: read('SELECT * FROM events ORDER BY id') })
      } finally { db.close() }
    }
    assert.deepEqual(results[1], results[0], `sparse comparison seed ${seed}`)
    assert.deepEqual(results[2], results[0], `adaptive comparison seed ${seed}`)
  }
})

test('A replacement observed in an uncertain directory does not duplicate its old path or reappear later', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-uncertain-replace-')), root = path.join(base, 'data'), target = path.join(root, 'unreadable', 'item.bin')
  await fs.mkdir(root)
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-monitor-uncertain-replace-')); await fs.rm(base, { recursive: true, force: true }) })
  const at = Date.now() - 10000
  for (const [mode, finish] of (await strategies()).entries()) {
    const filename = path.join(base, `history-${mode}.sqlite`)
    for (const [round, identity, bytes, uncertain] of [[0, 'old', 10, []], [1, 'replacement', 12, [path.dirname(target)]], [2, 'replacement', 15, []], [3, 'replacement', 20, []]]) {
      const db = openMonitorDatabase(filename)
      try { const put = beginSnapshot(db); put(target, bytes, identity); finish(db, { root, rootIdentity: 'fixture', at: at + round * 1000, uncertain }) }
      finally { db.close() }
      const current = openMonitorDatabase(filename, { readOnly: true })
      try {
        const rows = current.prepare('SELECT key,bytes FROM files ORDER BY key').all().map(row => ({ ...row }))
        assert.deepEqual(rows, [{ key: identity, bytes }], `round ${round}, strategy ${mode}`)
      } finally { current.close() }
    }
    const db = openMonitorDatabase(filename, { readOnly: true })
    try {
      const events = db.prepare('SELECT before_bytes,after_bytes,added,removed,present_after FROM events ORDER BY id').all().map(row => ({ ...row }))
      assert.deepEqual(events, [{ before_bytes: 15, after_bytes: 20, added: 5, removed: 0, present_after: 1 }])
    } finally { db.close() }
  }
})

test('Legacy duplicate paths in an uncertain directory are reconciled without false growth', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-legacy-duplicate-')), root = path.join(base, 'data'), target = path.join(root, 'uncertain', 'item.bin')
  await fs.mkdir(root)
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-monitor-legacy-duplicate-')); await fs.rm(base, { recursive: true, force: true }) })
  const at = Date.now() - 10000
  for (const [mode, finish] of (await strategies()).entries()) {
    const filename = path.join(base, `history-${mode}.sqlite`)
    for (const [round, identity, bytes, uncertain] of [[0, 'old', 10, []], [1, 'replacement', 12, [path.dirname(target)]], [2, null, 0, [path.dirname(target)]], [3, 'latest', 15, []], [4, 'latest', 20, []]]) {
      const db = openMonitorDatabase(filename)
      try {
        const put = beginSnapshot(db); if (identity) put(target, bytes, identity)
        finish(db, { root, rootIdentity: 'fixture', at: at + round * 1000, uncertain })
        if (round === 1) db.exec("INSERT INTO files(key,folder,name,bytes) SELECT 'old',folder,name,10 FROM files WHERE key='replacement'")
      } finally { db.close() }
    }
    const db = openMonitorDatabase(filename, { readOnly: true })
    try {
      assert.deepEqual(db.prepare('SELECT key,bytes FROM files').all().map(row => ({ ...row })), [{ key: 'latest', bytes: 20 }])
      assert.deepEqual(db.prepare('SELECT before_bytes,after_bytes,added,removed,present_after FROM events ORDER BY id').all().map(row => ({ ...row })),
        [{ before_bytes: 15, after_bytes: 20, added: 5, removed: 0, present_after: 1 }])
    } finally { db.close() }
  }
})

test('Ambiguous legacy paths outside uncertain areas stop without overwriting history', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-legacy-known-')), root = path.join(base, 'data'), filename = path.join(base, 'history.sqlite'), at = Date.now() - 10000
  await fs.mkdir(root)
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-monitor-legacy-known-')); await fs.rm(base, { recursive: true, force: true }) })
  let db = openMonitorDatabase(filename)
  let put = beginSnapshot(db); put(path.join(root, 'known', 'item.bin'), 10, 'old')
  finishSnapshot(db, { root, rootIdentity: 'fixture', at })
  db.exec("INSERT INTO files(key,folder,name,bytes) SELECT 'other',folder,name,12 FROM files WHERE key='old'"); db.close()
  db = openMonitorDatabase(filename)
  try {
    put = beginSnapshot(db); put(path.join(root, 'known', 'item.bin'), 20, 'new')
    assert.throws(() => finishSnapshot(db, { root, rootIdentity: 'fixture', at: at + 1000, uncertain: [path.join(root, 'elsewhere')] }), /无法确认/)
    db.exec('ROLLBACK')
    assert.equal(stateOf(db).at, at); assert.equal(db.prepare('SELECT count(*) AS n FROM files').get().n, 2)
  } finally { db.close() }
})

test('Cancellation during adaptive selection preserves the previous committed record', async t => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-monitor-adaptive-stop-')), root = path.join(base, 'data'), filename = path.join(base, 'monitor.sqlite')
  await fs.mkdir(root)
  t.after(async () => { assert.equal(path.dirname(base), os.tmpdir()); assert.ok(path.basename(base).startsWith('tv-monitor-adaptive-stop-')); await fs.rm(base, { recursive: true, force: true }) })
  let db = openMonitorDatabase(filename), at = Date.now() - 10000
  let put = beginSnapshot(db); put(path.join(root, 'old'), 10, 'id')
  finishSnapshot(db, { root, rootIdentity: 'fixture', at }); db.close()
  db = openMonitorDatabase(filename)
  try {
    put = beginSnapshot(db); put(path.join(root, 'old'), 20, 'id')
    let checks = 0
    assert.throws(() => finishSnapshot(db, { root, rootIdentity: 'fixture', at: at + 1000, isCancelled: () => ++checks === 2 }), /停止/)
    db.exec('ROLLBACK')
    assert.equal(stateOf(db).at, at)
    assert.equal(db.prepare('SELECT bytes FROM files').get().bytes, 10)
    assert.equal(db.prepare('SELECT count(*) AS n FROM checks').get().n, 1)
  } finally { db.close() }
})
