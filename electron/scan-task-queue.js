const { randomUUID } = require('node:crypto')

const stopped = () => Object.assign(Error('扫描已停止。'), { code: 'ABORT_ERR' })

// A cancelled running job keeps the slot until its reader has actually stopped.
function createScanTaskQueue({ onState = () => {} } = {}) {
  const waiting = []
  let active = null, disposed = false
  function emit(job, state, message) { try { onState({ id: job.id, label: job.label, scopes: job.scopes, state, ...(message ? { message } : {}) }) } catch {} }
  async function next() {
    if (active || disposed) return
    const job = waiting.shift()
    if (!job) return
    active = job
    emit(job, 'running')
    try {
      if (job.controller.signal.aborted) throw stopped()
      const result = await job.work(job.controller.signal)
      if (job.controller.signal.aborted) {
        if (typeof result?.dispose === 'function') await result.dispose()
        throw stopped()
      }
      emit(job, 'finished'); job.resolve(result)
    } catch (error) {
      if (job.controller.signal.aborted && !error.code) error.code = 'ABORT_ERR'
      emit(job, job.controller.signal.aborted ? 'stopped' : 'failed', error.message); job.reject(error)
    }
    finally { job.signal?.removeEventListener('abort', job.abort); active = null; job.closed(); next() }
  }
  function run({ label, scopes, signal, id = randomUUID() } = {}, work) {
    if (disposed || signal?.aborted) return Promise.reject(stopped())
    if (typeof work !== 'function' || typeof label !== 'string' || !Array.isArray(scopes)) return Promise.reject(Error('扫描任务缺少明确范围。'))
    return new Promise((resolve, reject) => {
      const job = { id, label, scopes: [...scopes], signal, work, resolve, reject, controller: new AbortController() }
      job.done = new Promise(closed => { job.closed = closed })
      job.abort = () => {
        job.controller.abort()
        const index = waiting.indexOf(job)
        if (index < 0) return
        waiting.splice(index, 1); signal?.removeEventListener('abort', job.abort)
        emit(job, 'stopped'); reject(stopped()); job.closed()
      }
      signal?.addEventListener('abort', job.abort, { once: true })
      waiting.push(job); emit(job, 'waiting')
      if (signal?.aborted) job.abort()
      next()
    })
  }
  return { run, busy: () => Boolean(active || waiting.length),
    async dispose() {
      disposed = true
      for (const job of [...waiting]) job.abort()
      if (active) {
        const job = active
        job.controller.abort()
        // Use the job's completion, not an arbitrary timer, as shutdown evidence.
        await job.done
      }
    } }
}

module.exports = { createScanTaskQueue }
