function createBackgroundMonitor({ app, createTray, buildMenu, monitor, openWindow, isBusy = () => false,
  onBusy = () => {}, onError = () => {} }) {
  let tray, quitting = false, disposed = false, refreshPromise, refreshAgain = false
  let status = { paused: false, enabledDrives: [], checking: false }
  const available = () => Boolean(tray && !tray.isDestroyed?.() && !disposed)
  function open() { if (!disposed && !quitting) openWindow() }
  async function action(task) {
    if (disposed || quitting) return
    try { await task(); await refresh() } catch (error) { onError(error) }
  }
  function render(message) {
    if (!available()) return
    const automatic = status.automaticScanningAvailable !== false
    const state = message || (status.checking ? '正在检查所选范围' : !automatic ? '自动全盘监管已停用' : status.paused ? '自动检查已暂停' : status.enabledDrives.length ? '后台监控中' : '未开启自动检查')
    tray.setToolTip('TrashVoid · ' + state)
    tray.setContextMenu(buildMenu([
      { label: state, enabled: false },
      { type: 'separator' },
      { label: '打开 TV', click: open },
      ...(automatic ? [{ label: status.paused ? '继续自动检查' : '暂停自动检查', enabled: status.enabledDrives.length > 0,
        click: () => action(async () => { const current = await monitor.status(); if (current.automaticScanningAvailable !== false) await monitor.setPaused(!current.paused) }) }] : []),
      { type: 'separator' },
      { label: '彻底退出', click: requestQuit }
    ]))
  }
  function refresh() {
    if (!available()) return Promise.resolve()
    if (refreshPromise) { refreshAgain = true; return refreshPromise }
    refreshPromise = Promise.resolve().then(() => monitor.status()).then(value => {
      if (!available()) return
      status = value; render()
    }, () => { status = { ...status, runInBackground: false }; render('记录设置无法读取') }).finally(() => {
      refreshPromise = null
      if (refreshAgain && available()) { refreshAgain = false; return refresh() }
    })
    return refreshPromise
  }
  function start() {
    if (available()) return true
    if (disposed) return false
    try {
      tray = createTray()
      tray.on('click', open); tray.on('double-click', open)
      render(); refresh()
      return true
    } catch { tray?.destroy?.(); tray = null; return false }
  }
  function requestQuit() {
    if (quitting || disposed) return false
    if (isBusy()) { open(); onBusy(); return false }
    quitting = true; app.quit(); return true
  }
  function beforeQuit(event) {
    if (isBusy()) {
      event.preventDefault(); quitting = false; open(); onBusy(); return false
    }
    quitting = true
    return true
  }
  function dispose() { disposed = true; tray?.destroy?.(); tray = null }
  return { start, refresh, requestQuit, beforeQuit, dispose, available,
    keepAlive: () => available() && !quitting && status.runInBackground !== false, isQuitting: () => quitting,
    cancelQuit: () => { quitting = false }, open }
}
module.exports = { createBackgroundMonitor }
