const PROTOCOL = 'trashvoid-assistant-v1'
const MAX_REPLY_BYTES = 48 * 1024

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

async function recognizeWithCustomAssistant({ port, prompt, kind, signal }) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('请先在「设置 → AI 助手」填写自定义助手的本机端口（1024–65535）。')
  }
  const base = `http://127.0.0.1:${port}/trashvoid/v1`
  const headers = { 'X-TrashVoid-Protocol': PROTOCOL }
  try {
    const response = await fetch(base + '/health', { headers, redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]) })
    const health = await readJson(response)
    if (health?.protocol !== PROTOCOL) throw new Error('接口协议不匹配。')
  } catch (error) {
    signal.throwIfAborted()
    throw new Error('未找到兼容的本机助手，请确认服务已启动、端口填写正确。', { cause: error })
  }

  const sessionKey = kind === 'cache-discovery'
    ? 'trashvoid-cache-discovery'
    : kind === 'test'
      ? 'trashvoid-test'
      : 'trashvoid-recognition'
  let data
  try {
    const response = await fetch(base + '/recognize', {
      method: 'POST', redirect: 'error', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, prompt, ephemeral: true, sessionKey }), signal: AbortSignal.any([signal, AbortSignal.timeout(120000)])
    })
    data = await readJson(response)
  } catch (error) {
    signal.throwIfAborted()
    throw new Error('自定义助手未能完成识别，请检查助手服务后重试。', { cause: error })
  }
  const text = typeof data?.text === 'string' ? data.text.trim() : ''
  if (!text || (kind === 'test' && !text.includes('TRASHVOID_ASSISTANT_READY'))) {
    throw new Error('自定义助手未返回有效结果，请核对接口格式。')
  }
  return text.slice(0, 12000)
}
module.exports = { recognizeWithCustomAssistant }
