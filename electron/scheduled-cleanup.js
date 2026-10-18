async function runScheduledCleanup(drive, { readConfig, scan, clean, record, withOperation = task => task() }) {
  let initial
  const shouldContinue = async () => {
    try {
      const current = await readConfig()
      return current.enabled === true && current.drive === drive && current.revision === initial.revision
    } catch { return false }
  }
  try {
    initial = await readConfig()
    if (!initial.enabled || initial.drive !== drive) return { status: 'skipped', count: 0, bytes: 0 }
    const result = await withOperation(async () => {
      if (!await shouldContinue()) return { status: 'cancelled', count: 0, bytes: 0, failed: 0 }
      const items = await scan(drive)
      return await shouldContinue()
        ? await clean(items, { shouldContinue })
        : { status: 'cancelled', count: 0, bytes: 0, failed: 0 }
    })
    await record({ ...result, drive })
    return result
  } catch (error) {
    const result = { status: error.code === 'TV_OPERATION_BUSY' ? 'skipped' : 'failed', drive, count: 0, bytes: 0, error: error.message }
    await record(result)
    return result
  }
}
module.exports = { runScheduledCleanup }
