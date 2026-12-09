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

test('DSH reuses unchanged defaults and checks the effective configuration on every request', async t => {
  const fs = require('node:fs/promises')
  const os = require('node:os')
  const path = require('node:path')
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-dsh-defaults-'))
  const executable = path.join(directory, 'fixture-dsh.exe')
  await fs.writeFile(executable, 'initial')
  t.after(async () => { await fs.unlink(executable); await fs.rmdir(directory) })

  const defaults = "- id: headless-runner\n  name: runner\n- id: tool-fs\n  name: filesystem\n"
  const patched = defaults + "  disabled: true\n"
  const probes = []
  let invalid = false
  const service = createAssistantRecognition({
    resolveProvider: async () => ({ executable, prefix: [] }),
    invoke: async (_exe, args, { input }) => {
      if (args.includes('--dump-default-config')) { probes.push('default'); return defaults }
      if (args.includes('--dump-config')) { probes.push('effective'); return invalid ? defaults : patched }
      assert.ok(args.includes('read-only'))
      assert.match(input, /示例缓存/)
      probes.push('model')
      return '固定测试结果'
    }
  })
  const recognize = () => service.recognize(1, randomUUID(), () => ({ kind: 'category', name: '示例缓存' }), 'dsh')
  assert.equal((await recognize()).text, '固定测试结果')
  assert.equal((await recognize()).text, '固定测试结果')
  assert.deepEqual(probes, ['default', 'effective', 'model', 'effective', 'model'])

  await fs.appendFile(executable, 'changed')
  await recognize()
  assert.deepEqual(probes.slice(-3), ['default', 'effective', 'model'])

  invalid = true
  await assert.rejects(recognize(), /无法核对的工具或插件/)
  assert.equal(probes.at(-1), 'effective')
  invalid = false
  await recognize()
  assert.deepEqual(probes.slice(-3), ['default', 'effective', 'model'])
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

test('Pairing waits for the intended service and checks a fresh reply', async t => {
  const { createServer } = require('node:http')
  const { recognizeWithCustomAssistant } = require('./custom-assistant')
  const pairingId = randomUUID()
  let healthCalls = 0, modelCalls = 0, answerChallenge = true
  const server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json')
    if (request.url.endsWith('/health')) {
      response.end(JSON.stringify({ protocol: 'trashvoid-assistant-v1', pairingId: ++healthCalls > 1 ? pairingId : 'unrelated' }))
      return
    }
    modelCalls++
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const payload = JSON.parse(Buffer.concat(chunks))
    const reply = payload.prompt.match(/TRASHVOID_ASSISTANT_READY_[a-f0-9-]{36}/)[0]
    response.end(JSON.stringify({ text: answerChallenge ? reply : 'TRASHVOID_ASSISTANT_READY' }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const options = { kind: 'test', port: server.address().port, pairingId, signal: new AbortController().signal }
  const timing = { retryMs: 10, waitMs: 500, requestMs: 500 }
  assert.match(await recognizeWithCustomAssistant(options, timing), /^TRASHVOID_ASSISTANT_READY_/)
  assert.equal(healthCalls, 2)
  assert.equal(modelCalls, 1)
  answerChallenge = false
  await assert.rejects(recognizeWithCustomAssistant(options, timing), /未返回有效结果/)
  await assert.rejects(recognizeWithCustomAssistant({ ...options, pairingId: randomUUID() }, { ...timing, waitMs: 65 }), /没等到本机助手/)
  const controller = new AbortController()
  const pending = recognizeWithCustomAssistant({ ...options, pairingId: randomUUID(), signal: controller.signal }, timing)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(modelCalls, 2)
})

test('pickAvailableCustomPort falls back to another free loopback port when preferred is occupied', async t => {
  const net = require('node:net')
  const { pickAvailableCustomPort } = require('./custom-assistant')
  const blocker = net.createServer()
  t.after(() => new Promise(resolve => blocker.close(() => resolve())))
  await new Promise((resolve, reject) => {
    blocker.once('error', reject)
    blocker.listen({ host: '127.0.0.1', port: 0, exclusive: true }, resolve)
  })
  const occupied = blocker.address().port
  const chosen = await pickAvailableCustomPort(occupied)
  assert.ok(Number.isInteger(chosen) && chosen >= 1024 && chosen <= 65535)
  assert.notEqual(chosen, occupied)
})

test('Alternative assistants receive bounded folder evidence without raw paths or generic unknown localDescription', async t => {
  const fs = require('node:fs/promises')
  const os = require('node:os')
  const path = require('node:path')
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-assistant-folder-'))
  const feedbackDir = path.join(root, 'feedback')
  const uuidDir = path.join(root, '4854a2fd-1f9f-405d-8ab5-7ca5c608ac27')
  await fs.mkdir(feedbackDir, { recursive: true })
  await fs.mkdir(uuidDir, { recursive: true })
  await fs.writeFile(path.join(feedbackDir, 'policy.xml'), '<config><ProductName>SampleTool</ProductName></config>')
  await fs.writeFile(path.join(uuidDir, 'data_4854a2fd-1f9f-405d-8ab5-7ca5c608ac27.json'), '{"app_name":"sample-cli","owner":"sample-org"}')
  t.after(async () => { await fs.rm(root, { recursive: true, force: true }) })
  const service = createAssistantRecognition({
    resolveProvider: async () => ({ executable: 'doubao.exe', prefix: [] }),
    invoke: async (_exe, _args, options) => {
      assert.ok(!options.input.includes(root))
      const data = JSON.parse(options.input.split('\n').at(-1))
      assert.equal(data.localDescription, undefined)
      assert.equal(data.path, undefined)
      assert.ok(data.evidence.subfolders.includes('feedback'))
      assert.ok(data.evidence.sampleFiles.some(f => f.includes('policy.xml')))
      assert.ok(data.evidence.sampleFiles.some(f => f.includes('data_<uuid>.json')))
      assert.ok(data.evidence.productClues.includes('SampleTool'))
      assert.ok(data.evidence.productClues.includes('sample-cli'))
      return '这是什么：SampleTool 的反馈目录。\n删了会怎样：一般没事。\n处理建议：可放心移入回收站。'
    }
  })
  const res = await service.recognize(1, randomUUID(), () => ({
    kind: 'folder',
    path: root,
    name: 'com.sample.tool',
    localDescription: '暂时看不出它是干什么用的。'
  }), 'doubao')
  assert.equal(res.usedSample, true)
  assert.match(res.text, /SampleTool/)
})
