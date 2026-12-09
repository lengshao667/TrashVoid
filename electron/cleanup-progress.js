function createCleanupProgress(send) {
  let started = false, lastPhase = null, pending, timer, closed = false
  function flush() {
    clearTimeout(timer); timer = undefined
    if (!pending) return
    const value = pending; pending = undefined
    try { send(value) } catch {}
  }
  return {
    update(value) {
      if (closed) return
      pending = value
      const phaseChanged = Boolean(value.phase && value.phase !== lastPhase)
      if (value.phase) lastPhase = value.phase
      const isComplete = value.percent != null
        ? value.percent >= 100
        : (value.total > 0 && value.completed >= value.total)
      if (!started || phaseChanged || isComplete) {
        started = true; flush(); return
      }
      if (!timer) timer = setTimeout(flush, 120)
    },
    close() { flush(); closed = true }
  }
}
module.exports = { createCleanupProgress }
