const test = require('node:test')
const assert = require('node:assert/strict')

test('Waiting-game preference defaults on, persists per user, and never changes state after a failed save', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const values = new Map([['other-setting', 'preserved']])
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: storage } })
  try {
    const fresh = await import('../src/utils/waiting-game-preference.mjs?fresh')
    assert.equal(fresh.waitingGameEnabled.value, true)
    assert.equal(values.size, 1, 'reading the default does not overwrite existing configuration')
    fresh.setWaitingGameEnabled(false)
    assert.equal(fresh.waitingGameEnabled.value, false)
    assert.equal(values.get(fresh.WAITING_GAME_STORAGE_KEY), 'false')
    const restart = await import('../src/utils/waiting-game-preference.mjs?restart')
    assert.equal(restart.waitingGameEnabled.value, false)
    restart.setWaitingGameEnabled(true)
    assert.equal(values.get(fresh.WAITING_GAME_STORAGE_KEY), 'true')
    assert.equal(values.get('other-setting'), 'preserved')
    values.set(fresh.WAITING_GAME_STORAGE_KEY, 'malformed')
    const malformed = await import('../src/utils/waiting-game-preference.mjs?malformed')
    assert.equal(malformed.waitingGameEnabled.value, true)
    assert.throws(() => malformed.setWaitingGameEnabled('false'), /开启或关闭/)
    storage.setItem = () => { throw Error('storage denied') }
    assert.throws(() => malformed.setWaitingGameEnabled(false), /设置未保存/)
    assert.equal(malformed.waitingGameEnabled.value, true)
    Object.defineProperty(window, 'localStorage', { get: () => { throw Error('storage unavailable') } })
    const unavailable = await import('../src/utils/waiting-game-preference.mjs?unavailable')
    assert.equal(unavailable.waitingGameEnabled.value, true)
    assert.throws(() => unavailable.setWaitingGameEnabled(false), /设置未保存/)
  } finally {
    if (original) Object.defineProperty(globalThis, 'window', original)
    else delete globalThis.window
  }
})

test('Settings and onboarding use the same short waiting-game label without changing guide entry points', async () => {
  const fs = require('node:fs/promises'), path = require('node:path')
  const { WAITING_GAME_LABEL } = await import('../src/data/waiting-game.mjs')
  const { onboardingSteps } = await import('../src/data/onboarding.mjs')
  const settings = onboardingSteps().find(step => step.target === 'settings')
  assert.ok(settings.text.includes(`「${WAITING_GAME_LABEL}」`))
  assert.doesNotMatch(settings.text, /关闭后只显示加载进度/, 'the tour page stays shorter; the switch itself explains the effect')
  const { WAITING_GAME_HELP } = await import('../src/data/waiting-game.mjs')
  assert.match(WAITING_GAME_HELP, /关闭后只显示加载进度/)
  assert.ok(settings.text.length <= 180)
  const view = await fs.readFile(path.join(__dirname, '../src/views/AdvancedView.vue'), 'utf8')
  assert.match(view, /active === 'other'[\s\S]*<WaitingGameSettings \/>/)
  assert.match(view, /active === 'other'[\s\S]*<ScanRecordSettings \/>/)
  assert.doesNotMatch(view, /activeGroupKey === 'schedule'[^>]*WaitingGameSettings/)
})
