const { app, BrowserWindow, shell } = require('electron')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const base = process.env.TV_AUDIT_TEST_ROOT
if (!base || !path.isAbsolute(base)) throw Error('An isolated audit fixture directory is required')
const data = path.join(base, 'user-data'), profile = path.join(base, 'profile')
const local = path.join(profile, 'AppData', 'Local'), temp = path.join(local, 'Temp')
const testFile = path.join(temp, 'old.tmp')
app.setPath('userData', data)
let deletes = 0
shell.trashItem = async () => { deletes++; throw Error('A scheduled audit must not delete') }
app.on('quit', (_event, code) => {
  const review = JSON.parse(fs.readFileSync(path.join(data, 'quick-audit.json'), 'utf8'))
  const history = JSON.parse(fs.readFileSync(path.join(data, 'schedule-history.json'), 'utf8'))
  fs.writeFileSync(path.join(base, 'result.json'), JSON.stringify({ code, windows: BrowserWindow.getAllWindows().length,
    deletes, fileBytes: fs.statSync(testFile).size, version: review.version, rows: review.items.length,
    status: history.runs[0].status, cleanedBytes: history.totalBytes }))
})
;(async () => {
  await fsp.mkdir(temp, { recursive: true }); await fsp.mkdir(data, { recursive: true })
  await fsp.writeFile(testFile, Buffer.alloc(3 * 1024 * 1024, 7))
  const old = new Date(Date.now() - 48 * 3600000)
  await fsp.utimes(testFile, old, old)
  await fsp.writeFile(path.join(data, 'schedule.json'), JSON.stringify({ enabled: true, frequency: '每30分钟', drive: 'C:', revision: 'fixture' }))
  Object.assign(process.env, { USERPROFILE: profile, APPDATA: path.join(profile, 'AppData', 'Roaming'),
    LOCALAPPDATA: local, TEMP: temp, TMP: temp, WINDIR: path.join(base, 'Windows') })
  require('../../electron/main.js')
})().catch(error => { console.error(error); app.exit(1) })
