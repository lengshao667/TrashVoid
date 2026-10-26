const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const logic = import('../src/utils/loading-runner.mjs')

test('The waiting game remains idle until started, and restart clears only game state', async () => {
  const { createRunner, advanceRunner, startRunner } = await logic
  const game = createRunner(350)
  advanceRunner(game, 10)
  assert.equal(game.distance, 0); assert.equal(game.entities.length, 0)
  startRunner(game); advanceRunner(game, .03)
  assert.ok(game.distance > 0)
  game.score = 12; game.status = 'over'; startRunner(game)
  assert.equal(game.score, 0); assert.equal(game.width, 350); assert.equal(game.status, 'running')
})

test('Jump has anticipation, one grounded takeoff, a reachable arc and a cushioned landing', async () => {
  const { createRunner, startRunner, jumpRunner, advanceRunner, runnerPose } = await logic
  const game = createRunner(); startRunner(game)
  assert.equal(jumpRunner(game), true)
  assert.equal(runnerPose(game), 'takeoff')
  advanceRunner(game, .03)
  assert.equal(jumpRunner(game), false)
  let peak = game.y
  const poses = new Set()
  for (let i = 0; i < 38; i++) { advanceRunner(game, .03); peak = Math.max(peak, game.y); poses.add(runnerPose(game)) }
  assert.ok(peak > 125 && peak < 140)
  for (const pose of ['rising', 'falling', 'landing', 'running']) assert.ok(poses.has(pose))
  assert.equal(game.y, 0); assert.equal(game.velocity, 0)
  assert.equal(jumpRunner(game), true)
})

test('A large barrier ends the game on collision; jumping it awards no garbage points', async () => {
  const { createRunner, startRunner, jumpRunner, advanceRunner, runnerX } = await logic
  const barrier = x => ({ id: 80, kind: 'barrier', x, width: 78, height: 60, bottom: 0, type: 1 })
  const hit = createRunner(); startRunner(hit); hit.entities.push(barrier(runnerX(hit) + 45))
  advanceRunner(hit, .03); assert.equal(hit.status, 'over')
  const distance = hit.distance; advanceRunner(hit, .03); assert.equal(hit.distance, distance)
  const jump = createRunner(); startRunner(jump); jump.entities.push(barrier(runnerX(jump) + 110)); jumpRunner(jump)
  for (let i = 0; i < 34; i++) advanceRunner(jump, .03)
  assert.equal(jump.status, 'running'); assert.equal(jump.score, 0)
  for (let i = 0; i < 10; i++) advanceRunner(jump, .03)
  assert.equal(jump.score, 0)
})

test('Stalled frames, paused games and invalid elapsed times cannot move obstacles unexpectedly', async () => {
  const { createRunner, startRunner, advanceRunner } = await logic
  const game = createRunner(); startRunner(game)
  advanceRunner(game, 20)
  assert.ok(game.distance <= 11.02)
  const distance = game.distance
  for (const seconds of [NaN, Infinity, -1, 0]) advanceRunner(game, seconds)
  assert.equal(game.distance, distance)
  game.status = 'paused'; advanceRunner(game, .05); assert.equal(game.distance, distance)
})

test('Generated barriers have low-wide and high-narrow shapes, and do not score on passing', async () => {
  const { createRunner, startRunner, advanceRunner, barrierShape } = await logic
  assert.deepEqual(barrierShape(0), { heightClass: 'low', width: 56, height: 32 })
  assert.deepEqual(barrierShape(5), { heightClass: 'high', width: 40, height: 70 })
  for (const width of [240, 350, 720, 1400]) {
    const game = createRunner(width); startRunner(game)
    for (let i = 0; i < 1200; i++) {
      game.y = 100; game.velocity = 0
      advanceRunner(game, .05, () => .99)
      assert.equal(game.status, 'running')
      assert.ok(game.entities.length <= 6)
      assert.ok(game.entities.every(item => item.kind === 'barrier' ? item.width <= 64 && item.height <= 70 && ['low', 'high'].includes(item.heightClass) : item.kind === 'trash'))
    }
    assert.ok(game.spawnOrder > 3); assert.equal(game.score, 0)
  }
})

test('Every generated low/high barrier has a forgiving jump window at minimum and maximum speed', async () => {
  const { createRunner, startRunner, advanceRunner, jumpRunner, runnerX, barrierShape } = await logic
  for (const width of [240, 720]) for (const initialDistance of [0, 12000, 24000]) for (let type = 0; type < 6; type++) {
    const successful = []
    const speed = 220 + Math.min(initialDistance / 300, 80)
    for (let lead = 40; lead <= 230; lead += 2) {
      const game = createRunner(width); startRunner(game); game.distance = initialDistance; game.spawnIn = 99
      const item = { id: 80, kind: 'barrier', x: runnerX(game) + lead, bottom: 0, type, ...barrierShape(type) }
      game.entities.push(item); jumpRunner(game)
      for (let frame = 0; frame < 120 && game.status === 'running'; frame++) advanceRunner(game, 1 / 120)
      if (game.status === 'running' && item.x + item.width < runnerX(game) + 24) successful.push(lead)
    }
    assert.ok(successful.length > 0, 'every barrier is physically jumpable')
    assert.ok((successful.at(-1) - successful[0]) / speed >= .18, 'at least 180ms of valid jump timing, not a one-frame trick')
  }
})

test('Ground and hanging trash both spawn; hanging trash fits below its rope and is unreachable from the ground', async () => {
  const { createRunner, startRunner, advanceRunner, runnerMouth, inSuctionRange, hangingTrashShape, RUNNER_TRACK_HEIGHT, RUNNER_GROUND_OFFSET } = await logic
  for (let type = 0; type < 6; type++) {
    const game = createRunner(720), shape = hangingTrashShape(type), mouth = runnerMouth(game)
    assert.ok(RUNNER_GROUND_OFFSET + shape.bottom + shape.height < RUNNER_TRACK_HEIGHT - 8)
    assert.equal(shape.hanging, true)
    for (let dx = 0; dx <= 200; dx++) assert.equal(inSuctionRange(game, {
      id: 80, kind: 'trash', type, x: mouth.x + dx - shape.width / 2, ...shape
    }), false, 'standing suction can never collect hanging trash')
  }
  for (const width of [240, 350, 720]) {
    const game = createRunner(width), seen = new Set(); startRunner(game)
    for (let i = 0; i < 500; i++) {
      game.y = 100; game.velocity = 0; advanceRunner(game, .05, () => .8)
      for (const item of game.entities) if (item.kind === 'trash') seen.add(item.hanging ? 'hanging' : 'ground')
      assert.ok(game.entities.length <= 6)
    }
    assert.deepEqual([...seen].sort(), ['ground', 'hanging']); assert.equal(game.score, 0)
  }
})

test('All hanging heights have a forgiving jump-and-suction window on narrow and wide tracks at every speed', async () => {
  const { createRunner, startRunner, advanceRunner, jumpRunner, runnerMouth, hangingTrashShape, inSuctionRange, absorbRunner } = await logic
  for (const width of [240, 720]) for (const initialDistance of [0, 12000, 24000]) for (let type = 0; type < 3; type++) {
    const successful = [], speed = 220 + Math.min(initialDistance / 300, 80)
    for (let lead = 100; lead <= 400; lead += 4) {
      const game = createRunner(width); startRunner(game); game.spawnIn = 99; game.distance = initialDistance
      const item = { id: 80, kind: 'trash', type, x: runnerMouth(game).x + lead - 21, ...hangingTrashShape(type) }
      game.entities.push(item); assert.equal(absorbRunner(game), false); assert.equal(game.score, 0)
      jumpRunner(game)
      for (let frame = 0; frame < 120 && game.score === 0; frame++) {
        advanceRunner(game, 1 / 120)
        if (game.y > 0 && inSuctionRange(game, item)) absorbRunner(game)
      }
      if (game.score === 1) {
        successful.push(lead); assert.ok(game.y > 0); assert.equal(game.entities.length, 0)
        assert.equal(game.effects[0].id, 80); assert.equal(absorbRunner(game), false); assert.equal(game.score, 1)
      }
    }
    assert.ok(successful.length > 0, 'every hanging height is physically reachable')
    assert.ok((successful.at(-1) - successful[0]) / speed >= .18, 'jump timing has at least 180ms of tolerance')
  }
})

test('Only range absorption scores; barriers, repeated hits and distant trash never count', async () => {
  const { createRunner, startRunner, absorbRunner, advanceRunner } = await logic
  const game = createRunner(350); startRunner(game); game.spawnIn = 99
  game.entities.push({ id: 80, kind: 'trash', x: 200, width: 42, height: 42, bottom: 8, type: 0 },
    { id: 81, kind: 'barrier', x: 160, width: 36, height: 64, bottom: 0, type: 1 },
    { id: 82, kind: 'trash', x: 380, width: 42, height: 42, bottom: 8, type: 4 })
  assert.equal(absorbRunner(game), true); assert.equal(game.score, 1)
  assert.equal(game.effects.length, 1); assert.equal(game.effects[0].id, 80)
  assert.equal(absorbRunner(game), false); assert.equal(game.score, 1)
  assert.ok(game.suction > 0, 'a miss still activates suction')
  assert.ok(game.entities.some(item => item.id === 81))
  assert.ok(game.entities.some(item => item.id === 82))
  for (let i = 0; i < 8; i++) advanceRunner(game, .05)
  assert.equal(game.effects.length, 0)
})

test('Empty suction is active for its duration and catches the first trash entering its range', async () => {
  const { createRunner, startRunner, absorbRunner, advanceRunner, runnerMouth, SUCTION_RANGE, SUCTION_DURATION } = await logic
  const game = createRunner(720); startRunner(game); game.spawnIn = 99
  const mouth = runnerMouth(game)
  game.entities.push({ id: 80, kind: 'trash', x: mouth.x + SUCTION_RANGE + 40 - 21, width: 42, height: 42, bottom: mouth.bottom - 21, type: 0 })
  assert.equal(absorbRunner(game), false); assert.equal(game.suction, SUCTION_DURATION); assert.equal(game.score, 0)
  for (let i = 0; i < 6; i++) advanceRunner(game, .05)
  assert.equal(game.score, 1); assert.equal(game.entities.length, 0)
  for (let i = 0; i < 4; i++) advanceRunner(game, .05)
  assert.equal(game.suction, 0)
})

test('The rendered sector and hit test agree at distance, angle, behind, visibility and jump-height boundaries', async () => {
  const { createRunner, runnerMouth, inSuctionRange, suctionArea, SUCTION_RANGE, SUCTION_HALF_ANGLE } = await logic
  const game = createRunner(720), mouth = runnerMouth(game)
  const trash = (dx, dy) => ({ kind: 'trash', x: mouth.x + dx - 21, bottom: mouth.bottom + dy - 21, width: 42, height: 42 })
  assert.equal(inSuctionRange(game, trash(SUCTION_RANGE, 0)), true)
  assert.equal(inSuctionRange(game, trash(SUCTION_RANGE + .01, 0)), false)
  const edgeX = Math.cos(SUCTION_HALF_ANGLE) * 170, edgeY = Math.sin(SUCTION_HALF_ANGLE) * 170
  assert.equal(inSuctionRange(game, trash(edgeX, edgeY)), true)
  assert.equal(inSuctionRange(game, trash(edgeX, edgeY + .1)), false)
  assert.equal(inSuctionRange(game, trash(-1, 0)), false)
  assert.equal(inSuctionRange(game, { ...trash(80, 0), kind: 'barrier' }), false)
  const area = suctionArea(game)
  assert.equal(area.width, SUCTION_RANGE); assert.equal(area.left, mouth.x)
  assert.equal(area.height, Math.sin(SUCTION_HALF_ANGLE) * SUCTION_RANGE * 2)
  game.width = mouth.x + 50
  assert.equal(inSuctionRange(game, trash(100, 0)), false)
  game.width = 720; game.y = 130
  assert.equal(inSuctionRange(game, trash(100, 0)), false, 'airborne suction does not reach ground trash outside the displayed cone')
})

test('One activation collects at most one item; pause and game-over never launch suction', async () => {
  const { createRunner, startRunner, absorbRunner, advanceRunner, runnerMouth } = await logic
  const game = createRunner(720); startRunner(game); game.spawnIn = 99
  const mouth = runnerMouth(game)
  game.entities.push(...[60, 100].map((dx, index) => ({ id: index + 80, kind: 'trash', x: mouth.x + dx - 21, bottom: mouth.bottom - 21, width: 42, height: 42, type: 0 })))
  assert.equal(absorbRunner(game), true); assert.equal(game.effects[0].id, 80)
  for (let i = 0; i < 4; i++) advanceRunner(game, .05)
  assert.equal(game.score, 1)
  assert.equal(absorbRunner(game), true); assert.equal(game.score, 2)
  game.status = 'paused'; const suction = game.suction
  assert.equal(absorbRunner(game), false); advanceRunner(game, .05); assert.equal(game.suction, suction)
  game.status = 'over'; assert.equal(absorbRunner(game), false); assert.equal(game.score, 2)
})

test('The original-style sprite uses validated atlas frames, timed cycles and every jump stage', async () => {
  const { runnerSpriteFrame } = await import('../src/utils/runner-sprite.mjs')
  const manifest = JSON.parse(await fs.readFile(path.join(__dirname, '../src/assets/pearl-runner/manifest.json'), 'utf8'))
  assert.equal(manifest.degraded_static_fallback, false)
  assert.deepEqual(Object.fromEntries(Object.entries(manifest.animation.rows).map(([name, row]) => [name, row.frames])), { idle: 4, run: 8, jump: 5, suction: 4 })
  for (const [row, rectangles] of Object.entries(manifest.frame_layout.rows)) {
    assert.equal(rectangles.length, manifest.animation.rows[row].frames)
    for (const rect of rectangles) assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.w <= manifest.frame_layout.sheetWidth && rect.y + rect.h <= manifest.frame_layout.sheetHeight)
  }
  const indices = new Set()
  for (let time = 0; time < 664; time += 20) indices.add(runnerSpriteFrame(manifest, { pose: 'running', distance: time / 1000 * 220 }).index)
  assert.equal(indices.size, 8)
  assert.equal(runnerSpriteFrame(manifest, { pose: 'running', distance: 664 / 1000 * 220 }).index, 0)
  assert.equal(runnerSpriteFrame(manifest, { pose: 'running', distance: 70, reduced: true }).row, 'idle')
  const poses = [['takeoff', 0, 0], ['rising', 45, 1], ['rising', 130, 2], ['falling', 45, 3], ['landing', 0, 4]]
  for (const [pose, height, index] of poses) {
    const frame = runnerSpriteFrame(manifest, { pose, height, sucking: true })
    assert.equal(frame.row, 'jump'); assert.equal(frame.index, index)
  }
  for (const [progress, index] of [[0, 0], [.25, 1], [.5, 2], [.99, 3], [1, 3]]) {
    assert.equal(runnerSpriteFrame(manifest, { pose: 'running', sucking: true, suctionProgress: progress }).index, index)
  }
})

test('Rejected vector drawing and skeletal legs are not hidden behind a sprite failure', async () => {
  const component = await fs.readFile(path.join(__dirname, '../src/components/RunnerCharacter.vue'), 'utf8')
  assert.doesNotMatch(component, /<svg|characterPose|polyline|rig-foot/)
  assert.match(component, /小人图片未加载/)
  assert.match(component, /manifest\.frame_layout\.sheetWidth/)
  assert.doesNotMatch(component, /requestAnimationFrame|setInterval/)
  await assert.rejects(fs.access(path.join(__dirname, '../src/utils/runner-character-pose.mjs')))
})

test('Game has no backend permissions, and owns and releases its animation/listeners', async () => {
  const component = await fs.readFile(path.join(__dirname, '../src/components/LoadingRunner.vue'), 'utf8')
  assert.doesNotMatch(component, /trashVoidAPI|localStorage|fetch\(|setInterval|addEventListener\(['"]key/)
  assert.match(component, /cancelAnimationFrame\(animation\)/)
  assert.match(component, /onBeforeUnmount/)
  assert.match(component, /visibility\?\.disconnect\(\)/)
  assert.match(component, /1000 \/ 30/)
  const rig = await fs.readFile(path.join(__dirname, '../src/components/RunnerCharacter.vue'), 'utf8')
  assert.match(rig, /prefers-reduced-motion: reduce/)
  assert.match(rig, /removeEventListener\('change', motion\)/)
})

test('Scan dialog and regular loading share the same opt-in preference and timer lifecycle', async () => {
  const read = name => fs.readFile(path.join(__dirname, '../src/components/', name), 'utf8')
  const [waiting, dialog, progress] = await Promise.all([read('WaitingGame.vue'), read('UnifiedScanDialog.vue'), read('ScanProgress.vue')])
  assert.match(waiting, /props\.enabled && waitingGameEnabled\.value/)
  assert.match(waiting, /onBeforeUnmount\(\(\) => clearTimeout\(delay\)\)/)
  assert.doesNotMatch(waiting, /trashVoidAPI|fetch\(|requestAnimationFrame|setInterval/)
  assert.match(dialog, /<WaitingGame :enabled="visible && waiting && !stopping" compact/)
  assert.match(progress, /<WaitingGame :enabled="playable"/)
  assert.doesNotMatch(progress, /setTimeout|LoadingRunner/)
})
