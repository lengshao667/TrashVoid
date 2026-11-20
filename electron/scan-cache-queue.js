function createScanCacheQueue({ save, clear }) {
  let revision = 0, readable = true, pending = Promise.resolve()
  function enqueue(work) {
    const result = pending.catch(() => {}).then(() => new Promise(resolve => setImmediate(resolve))).then(work)
    pending = result.catch(() => {})
    return result
  }
  function schedule(result) {
    const id = ++revision; readable = false
    enqueue(async () => {
      if (id !== revision) return
      await save(result)
      if (id === revision) readable = true
    }).catch(() => {})
  }
  function invalidate() {
    const id = ++revision; readable = false
    return enqueue(async () => {
      await clear()
      if (id === revision) readable = true
    })
  }
  async function read(load, finish = value => value) {
    await pending
    if (!readable) return null
    const id = revision
    const value = await load()
    if (!readable || id !== revision) return null
    return finish(value)
  }
  return { schedule, invalidate, read, async canRead() { await pending; return readable }, idle: () => pending }
}
module.exports = { createScanCacheQueue }
