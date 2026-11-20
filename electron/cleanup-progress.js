function createCleanupProgress(send) {
  let started = false, pending, timer, closed = false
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
      if (!started || (value.total > 0 && value.completed >= value.total)) {
        started = true; flush(); return
      }
      if (!timer) timer = setTimeout(flush, 120)
    },
    close() { flush(); closed = true }
  }
}
module.exports = { createCleanupProgress }
