export function createAiRequestScope() {
  let context = '', serial = 0, active = null
  const isCurrent = ticket => Boolean(ticket && active === ticket && ticket.context === context)
  function setContext(next) {
    if (context === next) return
    context = next
    if (active?.destination === next) { active.context = next; active.destination = null }
    else active = null
  }
  function start(key) {
    active = { id: ++serial, key, context, transferred: false, destination: null, inspectionPending: false }
    return active
  }
  function transfer(id, key, destination) {
    if (!isCurrent(active) || active.id !== id || active.key !== key) return false
    active.transferred = true; active.destination = destination; active.inspectionPending = true
    return true
  }
  function inspectionStarted(key) {
    if (isCurrent(active) && active.transferred && active.inspectionPending && active.key === key) {
      active.inspectionPending = false
    } else active = null
  }
  function detach(ticket) { if (active === ticket && !ticket.transferred) active = null }
  function finish(ticket) { if (active === ticket) active = null }
  return { start, setContext, isCurrent, transfer, inspectionStarted, detach, finish }
}

export const aiRequestScope = createAiRequestScope()
export const aiTargetKey = (applicationId, path) => applicationId ? `application:${applicationId}` : `path:${path}`
