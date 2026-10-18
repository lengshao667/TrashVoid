export const RUNNER_WIDTH = 96
export const RUNNER_HEIGHT = 96
export const RUNNER_TRACK_HEIGHT = 260
export const RUNNER_GROUND_OFFSET = 19
export const SUCTION_RANGE = 180
export const SUCTION_HALF_ANGLE = 24 * Math.PI / 180
export const SUCTION_DURATION = .4

export function createRunner(width = 720) {
  return { width: Math.max(240, Number(width) || 720), status: 'idle', y: 0, velocity: 0,
    score: 0, distance: 0, spawnIn: .4, nextId: 0, spawnOrder: 0, takeoff: 0, landing: 0,
    suction: 0, suctionCollected: false, feedback: '', feedbackFor: 0, entities: [], effects: [] }
}

export function runnerX(state) { return state.width < 420 ? 22 : 44 }

export function runnerPose(state) {
  if (state.takeoff > 0) return 'takeoff'
  if (state.y > 0) return state.velocity > 0 ? 'rising' : 'falling'
  if (state.landing > 0) return 'landing'
  return state.status === 'running' ? 'running' : 'idle'
}

export function runnerMouth(state) { return { x: runnerX(state) + RUNNER_WIDTH * .66, bottom: state.y + RUNNER_HEIGHT * .34 } }

export function suctionArea(state) {
  const mouth = runnerMouth(state), halfHeight = Math.sin(SUCTION_HALF_ANGLE) * SUCTION_RANGE
  const edgeX = Math.cos(SUCTION_HALF_ANGLE) * SUCTION_RANGE
  return { left: mouth.x, bottom: mouth.bottom - halfHeight, width: SUCTION_RANGE, height: halfHeight * 2,
    path: `M0 ${halfHeight} L${edgeX} 0 A${SUCTION_RANGE} ${SUCTION_RANGE} 0 0 1 ${edgeX} ${halfHeight * 2} Z` }
}

export function inSuctionRange(state, item) {
  if (item.kind !== 'trash') return false
  const mouth = runnerMouth(state), centerX = item.x + item.width / 2
  const dx = centerX - mouth.x, dy = item.bottom + item.height / 2 - mouth.bottom
  return dx >= 0 && centerX < state.width && dx * dx + dy * dy <= SUCTION_RANGE ** 2 + 1e-6 &&
    Math.abs(dy) <= dx * Math.tan(SUCTION_HALF_ANGLE) + 1e-6
}

export function barrierShape(type) {
  const size = Math.floor(type / 2)
  return type % 2 === 0 ? { heightClass: 'low', width: 56 + size * 4, height: 32 + size * 3 }
    : { heightClass: 'high', width: 32 + size * 4, height: 58 + size * 6 }
}

export function hangingTrashShape(type) {
  // Above the standing cone, but within the existing jump arc; no range boost.
  return { width: 42, height: 42, bottom: 134 + type % 3 * 12, hanging: true }
}

export function startRunner(state) {
  Object.assign(state, createRunner(state.width), { status: 'running' })
}

export function jumpRunner(state) {
  if (state.status !== 'running' || state.y > 0 || state.velocity > 0 || state.takeoff > 0 || state.landing > 0) return false
  state.takeoff = .06
  return true
}

function collectInRange(state) {
  if (state.status !== 'running' || state.suction <= 0 || state.suctionCollected) return false
  const target = state.entities.filter(item => inSuctionRange(state, item)).sort((a, b) => a.x - b.x)[0]
  if (!target) return false
  // Remove before awarding a point so repeated clicks cannot collect it again.
  state.entities = state.entities.filter(item => item.id !== target.id)
  state.effects.push({ ...target, age: 0, duration: .34 })
  state.effects = state.effects.slice(-4)
  state.score++; state.suctionCollected = true; state.feedback = '+1'; state.feedbackFor = .6
  return true
}

export function absorbRunner(state) {
  if (state.status !== 'running') return false
  state.suction = SUCTION_DURATION; state.suctionCollected = false
  state.feedback = ''; state.feedbackFor = 0
  return collectInRange(state)
}

export function advanceRunner(state, seconds, random = Math.random) {
  if (state.status !== 'running' || !Number.isFinite(seconds) || seconds <= 0) return
  // Bound stalled frames and subdivide motion so a fast obstacle cannot skip a hit.
  let remaining = Math.min(seconds, .05)
  while (remaining > 0 && state.status === 'running') {
    const dt = Math.min(remaining, 1 / 120), speed = 220 + Math.min(state.distance / 300, 80)
    remaining -= dt
    state.distance += speed * dt
    state.landing = Math.max(0, state.landing - dt)
    state.suction = Math.max(0, state.suction - dt)
    state.feedbackFor = Math.max(0, state.feedbackFor - dt)
    if (state.takeoff > 0) {
      state.takeoff = Math.max(0, state.takeoff - dt)
      if (state.takeoff === 0) state.velocity = 650
    } else {
      const wasAirborne = state.y > 0
      state.y = Math.max(0, state.y + state.velocity * dt)
      state.velocity = state.y > 0 ? state.velocity - 1600 * dt : 0
      if (wasAirborne && state.y === 0) state.landing = .1
    }
    for (const effect of state.effects) effect.age += dt
    state.effects = state.effects.filter(effect => effect.age < effect.duration)
    state.spawnIn -= dt
    if (state.spawnIn <= 0 && state.entities.length < 6) {
      const type = Math.min(5, Math.floor(random() * 6))
      const spawnType = ['trash', 'barrier', 'hanging', 'trash', 'barrier', 'hanging'][state.spawnOrder++ % 6]
      const kind = spawnType === 'barrier' ? 'barrier' : 'trash'
      state.entities.push({ id: ++state.nextId, kind, x: state.width + 8,
        ...(kind === 'barrier' ? { ...barrierShape(type), bottom: 0 }
          : spawnType === 'hanging' ? hangingTrashShape(type) : { width: 42, height: 42, bottom: 8 + type % 2 * 10 }),
        type: kind === 'trash' ? [0, 3, 4, 5][type % 4] : type })
      state.spawnIn = 1.75 + random() * .45
    }
    const x = runnerX(state)
    for (const item of state.entities) {
      item.x -= speed * dt
      if (item.kind === 'barrier' && x + 24 < item.x + item.width - 4 && x + RUNNER_WIDTH - 18 > item.x + 4 && state.y + 10 < item.height - 4) {
        state.status = 'over'
        state.suction = 0
        state.effects = []
        break
      }
    }
    state.entities = state.entities.filter(item => item.x + item.width > 0)
    collectInRange(state)
  }
}
