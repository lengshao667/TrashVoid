// One progress measure for every page. The pipeline reports how many directories
// this task finished and how many are still queued, so the ratio is real work
// done rather than an animated guess. Keep 100% for completion: a scan that stops
// at 99% still tells the user something is running.
//
// A sync reuses the index built by an earlier scan, so its `directories` is the
// whole snapshot (hundreds of thousands) while only a few directories are queued
// for this task. Reading that as "done" made the bar jump to ~98% immediately.
// Per-task counters (`changedDirectories`) win whenever they are present.
export function scanPercent(value = {}) {
  // Producers that know the total (for example the disk monitor walking a known
  // number of files) send an explicit percentage; trust it over the queue ratio.
  if (value.percent != null) {
    const exact = Number(value.percent)
    if (Number.isFinite(exact)) return Math.min(99, Math.max(1, Math.round(exact)))
  }
  const perTask = value.changedDirectories
  const done = Number(perTask != null ? perTask : value.directories) || 0
  const pending = Number(value.pendingDirectories) || 0
  if (!pending || done <= 0) return null
  return Math.min(99, Math.max(1, Math.round((done / (done + pending)) * 100)))
}

// Progress messages arrive out of order across channels; the bar never goes back.
export function higherPercent(current, value) {
  const next = scanPercent(value)
  if (next == null) return current
  return Math.max(Number(current) || 0, next)
}

// Only use a fixed, producer-supplied total for the current stage.
export function measuredPercent(value = {}) {
  const { workDone, workTotal } = value
  if (!Number.isFinite(workDone) || !Number.isFinite(workTotal) || workTotal <= 0 || workDone < 0 || workDone > workTotal) return null
  return Math.floor(workDone / workTotal * 100)
}
