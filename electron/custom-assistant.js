const net = require('node:net')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const DEFAULT_CUSTOM_PORT = 17862
const PROTOCOL = 'trashvoid-assistant-v1'
const MAX_REPLY_BYTES = 48 * 1024

function probeLoopbackPort(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', reject)
    server.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      const address = server.address()
      const chosen = typeof address === 'object' && address ? address.port : 0
      server.close(closeError => {
        if (closeError) reject(closeError)
        else if (Number.isInteger(chosen) && chosen >= 1024 && chosen <= 65535) resolve(chosen)
        else reject(new Error('无法分配可用的本机端口。'))
      })
    })
  })
}

async function pickAvailableCustomPort(preferred = DEFAULT_CUSTOM_PORT) {
  if (Number.isInteger(preferred) && preferred >= 1024 && preferred <= 65535) {
    try { return await probeLoopbackPort(preferred) } catch {}
  }
  return probeLoopbackPort(0)
}

async function readJson(response) {
  if (!response.ok || !response.body || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
    await response.body?.cancel()
    throw new Error('自定义助手未返回有效的 JSON。')
  }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > MAX_REPLY_BYTES) throw new Error('自定义助手返回的结果太长。')
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw new Error('自定义助手返回了无法读取的 JSON。') }
}

async function recognizeWithCustomAssistant({ port, prompt, kind, pairingId, signal }, { retryMs = 1600, waitMs = 180000, requestMs = 120000 } = {}) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('请先在「设置 → AI 助手」填写自定义助手的本机端口（1024–65535）。')
  }
  const base = `http://127.0.0.1:${port}/trashvoid/v1`
  const headers = { 'X-TrashVoid-Protocol': PROTOCOL }
  const pairing = pairingId !== undefined
  if (pairing && (kind !== 'test' || typeof pairingId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(pairingId))) {
    throw new Error('连接请求无效，请重新生成连接话术。')
  }
  const healthSignal = pairing ? AbortSignal.any([signal, AbortSignal.timeout(waitMs)]) : signal
  do {
    try {
      const response = await fetch(base + '/health', { headers, redirect: 'error',
        signal: AbortSignal.any([healthSignal, AbortSignal.timeout(2000)]) })
      const health = await readJson(response)
      if (health?.protocol === PROTOCOL && (!pairing || health.pairingId === pairingId)) break
    } catch {
      signal.throwIfAborted()
    }
    if (!pairing) throw new Error('未找到兼容的本机助手，请确认服务已启动、端口填写正确。')
    try { await delay(retryMs, undefined, { signal: healthSignal }) }
    catch {
      signal.throwIfAborted()
      throw new Error('没等到本机助手，请确认它已按本次话术实际启动服务，然后重试。')
    }
  } while (true)

  // The health route identifies the intended bridge; the model must also answer a fresh challenge.
  const ready = pairing ? 'TRASHVOID_ASSISTANT_READY_' + randomUUID() : 'TRASHVOID_ASSISTANT_READY'
  if (pairing) prompt = '请只回复 ' + ready + '。无需调用任何工具。'
  const sessionKey = kind === 'cache-discovery'
    ? 'trashvoid-cache-discovery'
    : kind === 'test'
      ? 'trashvoid-test'
      : 'trashvoid-recognition'
  let data
  try {
    const response = await fetch(base + '/recognize', {
      method: 'POST', redirect: 'error', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, prompt, ephemeral: true, sessionKey }), signal: AbortSignal.any([signal, AbortSignal.timeout(requestMs)])
    })
    data = await readJson(response)
  } catch (error) {
    signal.throwIfAborted()
    throw new Error('自定义助手未能完成识别，请检查助手服务后重试。', { cause: error })
  }
  const text = typeof data?.text === 'string' ? data.text.trim() : ''
  if (!text || (kind === 'test' && (pairing ? text !== ready : !text.includes(ready)))) {
    throw new Error('自定义助手未返回有效结果，请核对接口格式。')
  }
  return text.slice(0, 12000)
}
module.exports = { recognizeWithCustomAssistant, pickAvailableCustomPort, DEFAULT_CUSTOM_PORT }
