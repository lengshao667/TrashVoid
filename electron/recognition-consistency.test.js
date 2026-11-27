const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { zip } = require('../scripts/fixtures/signatures.cjs')
const { inspectRecognition } = require('./recognition-engine')
const { recognitionPolicy } = require('./recognition-policy')
const { createFileInspector } = require('./file-inspector')
const { createAiService } = require('../scripts/fixtures/legacy-ai-service.cjs')
const encryption = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString() }
async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-recognition-consistency-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  return directory
}
test('Format and identity conflicts veto an authoritative tier without changing the deletion confidence field', () => {
  for (const conflict of ['formatConflict', 'identityConflict']) {
    const explanation = { source: 'verified-context', confidence: .99, [conflict]: true }
    const result = recognitionPolicy({ explanation })
    assert.equal(result.tier, 'conflicting-evidence'); assert.ok(result.confidence <= .49)
    assert.match(result.localConclusion, /冲突.*不能当作已确认用途/)
    assert.equal(explanation.confidence, .99)
  }
})
test('A ZIP named licenses.json cannot inherit a confirmed catalog answer or bypass AI analysis', async t => {
  const directory = await fixture(t), catalog = path.join(directory, 'catalog')
  await fs.mkdir(path.join(catalog, 'spdx'), { recursive: true }); await fs.mkdir(path.join(catalog, 'others'))
  await fs.writeFile(path.join(catalog, 'license.md'), 'fixture')
  const target = path.join(catalog, 'licenses.json'); await fs.writeFile(target, zip('fixture.txt'))
  const recognized = await inspectRecognition(target)
  assert.equal(recognized.signature.formatKind, 'archive')
  assert.equal(recognized.explanation.formatConflict, true)
  assert.equal(recognized.explanation.recognitionTier, 'conflicting-evidence')
  assert.match(recognized.explanation.what, /不一致.*尚未确认/)
  const item = await createFileInspector().inspect(target, 1)
  assert.equal(item.formatConflict, true); assert.equal(item.canDelete, false)
  let calls = 0
  const ai = createAiService({ directory: path.join(directory, 'profile'), encryption,
    request: async (_config, _key, body) => { calls++; assert.match(JSON.stringify(body), /统一识别策略.*conflicting-evidence/); return { choices: [{ message: { content: '这是压缩包，目录线索有冲突。清理结论：暂不建议清理。' } }] } },
    search: () => assert.fail('No external search authorized') })
  await ai.save({ enabled: true, provider: 'compatible', baseUrl: 'https://example.invalid/v1', model: 'fixture', key: 'FAKE', searchProvider: 'none' })
  const answer = await ai.analyze(target); assert.equal(calls, 1)
  assert.equal(answer.recognitionTrace.checks.find(step => step.rule === 'local-shortcut').reason, 'conflicting-evidence')
  assert.deepEqual(answer.recognitionTrace.conclusion.conflicts, ['format'])
})
test('Offline, external search and native search receive the same explicit core policy with mode-specific evidence', async t => {
  const directory = await fixture(t), folder = path.join(directory, 'Hogwarts Legacy', 'D3DGraphics')
  await fs.mkdir(folder, { recursive: true }); const target = path.join(folder, 'sample.ushaderprecache'); await fs.writeFile(target, 'fixture')
  const sources = [{ title: 'Hogwarts Legacy .ushaderprecache cache', url: 'https://example.com/fixture', snippet: 'Hogwarts Legacy .ushaderprecache shader cache.' }]
  for (const mode of ['offline', 'external', 'native']) {
    let captured
    const service = createAiService({ directory: path.join(directory, mode), encryption,
      request: async (_config, _key, body) => { captured = body; const choices = [{ message: { content: '这是游戏缓存。清理结论：不再需要时可以清理。' } }]; return mode === 'native' ? { output: { choices, search_info: { search_results: sources } } } : { choices } },
      search: async () => { assert.equal(mode, 'external'); return sources } })
    await service.save({ enabled: true, provider: mode === 'native' ? 'qwen' : 'compatible', baseUrl: 'https://example.invalid/v1', model: 'fixture', key: 'FAKE', searchProvider: mode === 'external' ? 'tavily' : 'none', searchKey: mode === 'external' ? 'FAKE' : '' })
    await service.analyze(target)
    const messages = captured.messages || captured.input.messages, instructions = messages[0].content
    for (const rule of [/统一识别策略/, /Windows、ProgramData 或 AppData 路径不能单独证明系统归属/, /删了会怎样：/, /不是删除教程/, /不能为了字数省略风险/, /网络资料不能否定已验证的文件格式/]) assert.match(instructions, rule, mode)
    if (mode === 'offline') { assert.match(instructions, /当前没有联网搜索/); assert.doesNotMatch(instructions, /先按网页证据|请联网核对|请联网搜索/) }
    else assert.match(instructions, /匹配的网页/)
    if (mode === 'external') assert.equal(messages[0].role, 'system')
  }
})
test('Display preserves regeneration uncertainty and moves a later startup failure into the conclusion', async () => {
  const { aiExplanationParts, corePurpose, cleaningConclusion } = await import('../src/utils/core-explanation.mjs')
  const uncertain = aiExplanationParts('这是应用保存的缓存，但是否能重新生成还不能确认。清理结论：暂不建议清理。')
  assert.match(uncertain.analysis, /是否能重新生成还不能确认/)
  const risky = aiExplanationParts('这是软件的配置文件。它会保存使用偏好。移除后可能导致软件无法启动。清理结论：不能直接清理。')
  assert.match(risky.advice, /无法启动/)
  assert.match(corePurpose('这是缓存。能否重新生成还需确认。'), /还需确认/)
  assert.match(corePurpose('公开资料：这是缓存。它保存加载结果。能否重新生成还需确认。'), /还需确认/)
  assert.match(aiExplanationParts('这是缓存（清理可能丢失资料，仅供参考）。清理结论：暂不建议清理。').advice, /丢失资料/)
  assert.match(cleaningConclusion({ roleKind: 'software-config', canDelete: false }, risky.analysis + risky.advice), /不能直接清理.*无法启动/)
})
test('Cleaning conclusions express suitability without deletion instructions and never accept AI permission', async () => {
  const { coreAdvice, cleaningConclusion } = await import('../src/utils/core-explanation.mjs')
  const ordinary = { kind: 'file', roleKind: 'media-file', canDelete: true }
  assert.match(coreAdvice(ordinary), /^不再需要时可以清理/)
  assert.match(cleaningConclusion(ordinary, '建议点击删除并移入回收站。'), /^不再需要时可以清理/)
  assert.doesNotMatch(cleaningConclusion(ordinary, '建议点击删除并移入回收站。'), /点击|回收站|执行|卸载/)
  assert.match(cleaningConclusion(ordinary, '具体用途尚未确认。建议先保留。'), /^暂不建议清理/)
  for (const uncertainty of ['具体用途无法确定。', '是否可以恢复尚不明确。', '数据用途还未核实。']) {
    assert.match(cleaningConclusion(ordinary, uncertainty), /^暂不建议清理/)
  }
  for (const roleKind of ['system-data', 'program-resource', 'executable', 'database', 'game-save', 'security-data']) {
    const result = cleaningConclusion({ roleKind, canDelete: false }, '不再需要时可以清理。请点击删除。')
    assert.match(result, /^不能直接清理/); assert.doesNotMatch(result, /点击|卸载功能|移入回收站/)
  }
  assert.match(coreAdvice({ roleKind: 'unknown', canDelete: false }), /^暂不建议清理/)
  assert.match(coreAdvice({ roleKind: 'installer', canDelete: false }), /^不能直接清理/)
  assert.match(coreAdvice({ roleKind: 'installer', canDelete: true }), /安装完成.*可以清理/)
})
