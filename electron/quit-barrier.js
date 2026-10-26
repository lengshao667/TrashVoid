// Electron does not await async will-quit listeners.
function createQuitBarrier({ busy, onBusy, stop, quit, onError }) {
  let pending, ready = false, closing = false
  function beforeQuit(event) {
    if (busy()) { event.preventDefault(); onBusy(); return false }
    if (ready) return true
    event.preventDefault()
    closing = true
    if (!pending) pending = Promise.resolve().then(stop).then(() => {
      ready = true; quit()
    }).catch(onError).finally(() => { pending = null })
    return false
  }
  return { beforeQuit, closing: () => closing }
}
module.exports = { createQuitBarrier }
