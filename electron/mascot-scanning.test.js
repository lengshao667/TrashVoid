const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')

test('Scanning has no outer progress ring and keeps the real progress display', async () => {
  const dashboard = await fs.readFile(path.join(__dirname, '../src/views/DashboardView.vue'), 'utf8')
  assert.doesNotMatch(dashboard, /scan-ring|--scan-progress|conic-gradient/)
  assert.match(dashboard, /Math\.round\(progress\.value\)/)
  assert.match(dashboard, /取消扫描/)
})

test('Scanning debris is decorative, bounded, continuously animated and separate from cleanup', async () => {
  const mascot = await fs.readFile(path.join(__dirname, '../src/components/HomeMascot.vue'), 'utf8')
  const pool = mascot.match(/const scanDebris = \[([\s\S]*?)\n\]/)?.[1]
  assert.ok(pool)
  assert.equal((pool.match(/id:/g) || []).length, 8)
  const lanes = [...pool.matchAll(/lane: (\d+)/g)].map(match => Number(match[1]))
  assert.ok(lanes.every(lane => lane <= 20 || lane >= 80), 'The central face remains clear')
  assert.match(mascot, /v-if="state === 'scanning' && !reduced" class="scan-debris" aria-hidden="true"/)
  assert.match(mascot, /animation:scan-trash-fall[^;]*infinite/)
  assert.match(mascot, /\.frog-lick,\.scan-debris\{display:none\}/)
  assert.match(mascot, /<MascotDebrisIcon class="scan-trash-icon"/)
  assert.match(mascot, /<MascotDebrisIcon class="debris-icon"/)
  assert.match(mascot, /if \(!\['cleaning', 'success'\]\.includes\(state\)\) \{ clearMeals\(\); return \}/)
})
