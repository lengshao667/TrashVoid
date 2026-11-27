const assert = require('node:assert/strict')
const { test } = require('node:test')
const { randomUUID } = require('node:crypto')
const { createAssistantRecognition } = require('./assistant-recognition')

const output = text => JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } })
  + '\n' + JSON.stringify({ type: 'turn.completed' })

test('Codex uses ChatGPT login and sends the selected category over stdin in a read-only session', async () => {
  const service = createAssistantRecognition({
    resolveExecutable: async () => 'codex.exe',
    invoke: async (exe, args, { input, cwd }) => {
      assert.equal(exe, 'codex.exe')
      if (args[0] === 'login') return 'Logged in using ChatGPT'
      assert.ok(args.includes('read-only'))
      assert.ok(args.includes('--ephemeral'))
      assert.ok(cwd)
      assert.equal(args.some(arg => arg.includes('Temp & 测试')), false)
      assert.match(input, /Temp & 测试/)
      return output('分类说明')
    }
  })
  assert.deepEqual(await service.recognize(1, randomUUID(), () => ({ kind: 'category', name: 'Temp & 测试' })),
    { text: '分类说明', usedLocalTools: false })
})

test('A cancelled request cannot deliver an answer even if its child returns late', async () => {
  let entered, finish
  const started = new Promise(resolve => { entered = resolve })
  const service = createAssistantRecognition({
    resolveExecutable: async () => 'codex.exe',
    invoke: async (_exe, args) => {
      if (args[0] === 'login') return 'Logged in using ChatGPT'
      entered()
      return new Promise(resolve => { finish = resolve })
    }
  })
  const id = randomUUID()
  const result = service.recognize(1, id, () => ({ kind: 'category', name: 'Temp' }))
  await started
  service.cancel(1, id)
  finish(output('旧结果'))
  await assert.rejects(result, /已取消/)
})

test('Alternative assistants receive a bounded file sample without the original path', async t => {
  const fs = require('node:fs/promises')
  const os = require('node:os')
  const path = require('node:path')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-assistant-evidence-'))
  const file = path.join(root, 'evidence.txt')
  t.after(async () => { await fs.unlink(file); await fs.rmdir(root) })
  await fs.writeFile(file, 'Sample app marker. ' + 'x'.repeat(20000))
  const service = createAssistantRecognition({
    resolveProvider: async id => { assert.equal(id, 'doubao'); return { executable: 'doubao.exe', prefix: [] } },
    invoke: async (exe, args, options) => {
      assert.equal(exe, 'doubao.exe')
      assert.ok(args.includes('ask_always'))
      assert.ok(!options.input.includes(root))
      assert.ok(!args.includes(file))
      const data = JSON.parse(options.input.split('\n').at(-1))
      assert.equal(data.evidence.textSample.length, 16384)
      assert.match(data.evidence.textSample, /^Sample app marker/)
      assert.equal(data.evidence.partial, true)
      return '文件用途'
    }
  })
  assert.deepEqual(await service.recognize(1, randomUUID(), () => ({ kind: 'file', path: file, name: 'evidence.txt' }), 'doubao'),
    { text: '文件用途', usedLocalTools: false, usedSample: true })
  await assert.rejects(service.recognize(1, randomUUID(), () => ({ kind: 'test' }), 'other'), /支持的 AI 助手/)
})

test('Custom assistant checks the loopback protocol before submitting recognition', async t => {
  const { createServer } = require('node:http')
  const requests = []
  let compatible = false
  const server = createServer(async (request, response) => {
    requests.push({ path: request.url, protocol: request.headers['x-trashvoid-protocol'] })
    response.setHeader('Content-Type', 'application/json')
    if (request.url === '/trashvoid/v1/health') {
      response.end(JSON.stringify({ protocol: compatible ? 'trashvoid-assistant-v1' : 'unknown' }))
      return
    }
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    requests.at(-1).payload = payload
    response.end(JSON.stringify({ text: payload.kind === 'test' ? 'TRASHVOID_ASSISTANT_READY' : '这是什么：软件的临时文件。' }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const port = server.address().port
  const service = createAssistantRecognition()
  await assert.rejects(service.recognize(1, randomUUID(), () => ({ kind: 'test' }), 'custom', port), /未找到兼容/)
  assert.equal(requests.length, 1)
  compatible = true
  const connected = await service.recognize(1, randomUUID(), () => ({ kind: 'test' }), 'custom', port)
  assert.equal(connected.text, 'TRASHVOID_ASSISTANT_READY')
  const recognized = await service.recognize(1, randomUUID(), () => ({ kind: 'category', name: '临时样本' }), 'custom', port)
  assert.equal(recognized.text, '这是什么：软件的临时文件。')
  assert.equal(requests.at(-1).protocol, 'trashvoid-assistant-v1')
  assert.match(requests.at(-1).payload.prompt, /临时样本/)
  assert.equal(requests.at(-1).payload.ephemeral, true)
  assert.equal(requests.at(-1).payload.sessionKey, 'trashvoid-recognition')
})

test('Doubao reuses a single session across calls and recovers if the session was deleted', async () => {
  const calls = []
  let failResumeOnce = false
  const service = createAssistantRecognition({
    resolveProvider: async () => ({ executable: 'doubao.exe', prefix: [] }),
    invoke: async (_exe, args, options) => {
      calls.push(args)
      const resumeIdx = args.indexOf('--resume')
      if (resumeIdx !== -1 && failResumeOnce) {
        failResumeOnce = false
        throw new Error('session not found')
      }
      const sid = resumeIdx !== -1 ? args[resumeIdx + 1] : `sess-${calls.length}`
      const replyText = /TRASHVOID_ASSISTANT_READY/.test(String(options?.input || '')) ? 'TRASHVOID_ASSISTANT_READY' : '这是缓存文件'
      return JSON.stringify({ result: { text: replyText, session_id: sid } })
    }
  })
  const first = await service.recognize(1, randomUUID(), () => ({ kind: 'category', name: 'A' }), 'doubao')
  assert.equal(first.text, '这是缓存文件')
  assert.equal(calls[0].includes('--resume'), false)

  const second = await service.recognize(1, randomUUID(), () => ({ kind: 'category', name: 'B' }), 'doubao')
  assert.equal(second.text, '这是缓存文件')
  assert.equal(calls[1][calls[1].indexOf('--resume') + 1], 'sess-1')

  failResumeOnce = true
  const third = await service.recognize(1, randomUUID(), () => ({ kind: 'category', name: 'C' }), 'doubao')
  assert.equal(third.text, '这是缓存文件')
  assert.equal(calls.length, 4)
  assert.equal(calls[3].includes('--resume'), false)

  // Test and cache-discovery calls stay ephemeral so formats never cross-contaminate Doubao sessions
  const probe = await service.recognize(1, randomUUID(), () => ({ kind: 'test' }), 'doubao')
  assert.equal(probe.text, 'TRASHVOID_ASSISTANT_READY')
  assert.equal(calls.at(-1).includes('--resume'), false)
  const discovery = await service.recognize(2, randomUUID(), () => ({ kind: 'cache-discovery', prompt: '[]' }), 'doubao')
  assert.equal(discovery.text, '这是缓存文件')
  assert.equal(calls.at(-1).includes('--resume'), false)
})

test('Rate-limit errors report the active provider name instead of hardcoding Codex', async () => {
  const service = createAssistantRecognition({
    resolveProvider: async () => ({ executable: 'claude.exe', prefix: [] }),
    invoke: async () => {
      throw Object.assign(new Error('failed'), { stdout: '', stderr: '429 Too Many Requests: rate_limit exceeded' })
    }
  })
  await assert.rejects(
    service.recognize(1, randomUUID(), () => ({ kind: 'category', name: 'Temp' }), 'claude'),
    /Claude Code 当前额度或请求频率受限/
  )
})
