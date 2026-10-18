export function runnerSpriteFrame(manifest, { pose = 'idle', distance = 0, height = 0, sucking = false, suctionProgress = 0, reduced = false } = {}) {
  let row = 'idle', index = 0
  if (['takeoff', 'rising', 'falling', 'landing'].includes(pose)) {
    row = 'jump'
    const phase = pose === 'takeoff' ? 0 : pose === 'landing' ? 1 : height >= 100 ? .5 : pose === 'rising' ? .25 : .75
    index = Math.round(phase * (manifest.animation.rows.jump.frames - 1))
  } else if (sucking) {
    row = 'suction'
    index = Math.min(manifest.animation.rows.suction.frames - 1,
      Math.floor(Math.max(0, Math.min(1, suctionProgress)) * manifest.animation.rows.suction.frames))
  } else if (pose === 'running' && !reduced) {
    row = 'run'
    const durations = manifest.animation.rows.run.durations_ms
    let elapsed = (Math.max(0, distance) / 220 * 1000) % durations.reduce((sum, value) => sum + value, 0)
    while (index < durations.length - 1 && elapsed >= durations[index]) { elapsed -= durations[index]; index++ }
  }
  const rect = manifest.frame_layout.rows[row][index]
  return { row, index, rect, marginX: manifest.cell.safe_margin_x, marginY: manifest.cell.safe_margin_y }
}
