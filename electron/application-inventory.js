const { mergeInstalledSoftware } = require('./application-identity')

// A session-only inventory: no disk-scan snapshots or filesystem manifests are persisted.
function createApplicationInventory({ listRegisteredApps, listWindowsAppxApps, listUserSoftware, decorate = async items => items }) {
  let revision = 0
  let registryPromise
  let basicPromise
  let detailsPromise
  let latest

  function reset() {
    revision += 1
    registryPromise = basicPromise = detailsPromise = latest = null
  }

  function registrations() {
    return registryPromise ||= Promise.resolve().then(listRegisteredApps)
  }

  function basic({ refresh = false } = {}) {
    if (refresh) reset()
    if (latest) return Promise.resolve(latest)
    const current = revision
    return basicPromise ||= registrations().then(records => {
      const snapshot = { items: mergeInstalledSoftware([], records, [], { analyze: false }), warnings: [], phase: 'basic', revision: current }
      if (current === revision) latest = snapshot
      return snapshot
    })
  }

  function details() {
    if (detailsPromise) return detailsPromise
    const current = revision
    detailsPromise = (async () => {
      const results = await Promise.allSettled([
        registrations(),
        Promise.resolve().then(listWindowsAppxApps),
        Promise.resolve().then(() => listUserSoftware({ measureDirectories: false }))
      ])
      const names = ['Windows 安装登记', 'Windows 应用包', '快捷方式和便携程序']
      const warnings = results.flatMap((result, index) => result.status === 'rejected' ? [`${names[index]}未读取完整，可点击“刷新应用”重试。`] : [])
      if (results.every(result => result.status === 'rejected')) throw new Error('应用清单未能读取，请刷新重试。')
      const [registered, packages, candidates] = results.map(result => result.status === 'fulfilled' ? result.value : [])
      let items = mergeInstalledSoftware(candidates, registered, packages)
      try { items = await decorate(items) } catch { warnings.push('部分图标或架构信息未能读取。') }
      const snapshot = { items, warnings, phase: 'complete', revision: current }
      if (current === revision) latest = snapshot
      return snapshot
    })()
    return detailsPromise
  }

  return { basic, details, invalidate: reset, revision: () => revision }
}

module.exports = { createApplicationInventory }
