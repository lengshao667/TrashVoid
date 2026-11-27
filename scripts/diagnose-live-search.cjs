// Run with Electron. Uses the existing saved credential only for its configured service.
const { app, safeStorage } = require('electron')
const fs = require('node:fs/promises')
const syncFs = require('node:fs')
const path = require('node:path')
const https = require('node:https')
const os = require('node:os')
const { createAiService, responsesEndpoint, endpoint, parseResponsesText } = require('./fixtures/legacy-ai-service.cjs')
const temp = syncFs.mkdtempSync(path.join(os.tmpdir(), 'trashvoid-live-probe-'))
const configDirectory = path.join(process.env.APPDATA, 'trashvoid-app')
// Chromium protects safeStorage with this OS-encrypted profile key. Copy only that
// encrypted field into the isolated probe profile; never export plaintext keys.
const state = JSON.parse(syncFs.readFileSync(path.join(configDirectory, 'Local State'), 'utf8'))
if (state.os_crypt) syncFs.writeFileSync(path.join(temp, 'Local State'), JSON.stringify({ os_crypt: state.os_crypt }))
app.setPath('userData', temp)
app.disableHardwareAcceleration()
const calls = []
function request(config, key, body, mode) {
  const url = mode === 'responses' ? responsesEndpoint(config) : endpoint(config)
  if (url.origin !== 'https://api.deepseek.com') throw new Error('Probe only supports the configured official DeepSeek service')
  const payload = JSON.stringify(body)
  if (payload.includes(configDirectory) || payload.includes(temp)) throw new Error('Unexpected private path in request')
  const entry = { endpoint: url.href, mode: mode || 'chat', model: body.model, tools: body.tools, startedAt: new Date().toISOString() }
  calls.push(entry)
  console.log(JSON.stringify({ requestStarted: { endpoint: entry.endpoint, model: entry.model, tools: entry.tools } }))
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` } }, res => {
      entry.httpStatus = res.statusCode
      let raw = ''; res.setEncoding('utf8')
      res.on('data', chunk => { raw += chunk; if (raw.length > 2 * 1024 * 1024) req.destroy(new Error('Response too large')) })
      res.on('end', () => {
        let data; try { data = JSON.parse(raw) } catch { return reject(new Error('Response is not JSON')) }
        entry.status = data.status; entry.errorCode = data.error?.code
        entry.outputTypes = (data.output || []).map(item => ({ type: item.type, status: item.status, actionType: item.action?.type }))
        entry.finalText = parseResponsesText(data).slice(0, 600)
        entry.usage = data.usage
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}; ${entry.errorCode || 'provider error'}`))
        resolve(data)
      })
      res.on('error', reject)
    })
    const timer = setTimeout(() => req.destroy(new Error('Live probe timed out after 45 seconds')), 45000)
    req.on('close', () => clearTimeout(timer)); req.on('error', reject); req.end(payload)
  })
}
app.whenReady().then(async () => {
  const started = Date.now()
  const configFile = path.join(configDirectory, 'ai-settings.json')
  const before = await fs.readFile(configFile)
  const report = { sample: 'BaiduNetdiskDownload', calls }
  try {
    const config = JSON.parse(before)
    if (!config.enabled || !config.secret) throw new Error('Saved AI service is not enabled or has no credential')
    if (new URL(config.baseUrl).origin !== 'https://api.deepseek.com') throw new Error('Configured service is not official DeepSeek')
    const folder = path.join(temp, report.sample); await fs.mkdir(folder)
    const service = createAiService({ directory: configDirectory, encryption: safeStorage, request })
    const result = await service.analyzeAutomatic(folder)
    report.result = { text: result.text, grounded: result.grounded, sourceCount: result.sources.length }
  } catch (error) { report.error = String(error.message).slice(0, 250) }
  finally {
    report.elapsedMs = Date.now() - started
    report.configUnchanged = before.equals(await fs.readFile(configFile))
    const output = path.resolve(__dirname, '../.trashvoid-private/live-search-probe.json')
    await fs.mkdir(path.dirname(output), { recursive: true })
    await fs.writeFile(output, JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report, null, 2))
    app.quit()
  }
}).catch(error => { console.error(error.message); app.exit(1) })
app.on('will-quit', () => {
  if (temp.startsWith(path.join(os.tmpdir(), 'trashvoid-live-probe-'))) syncFs.rmSync(temp, { recursive: true, force: true })
})
