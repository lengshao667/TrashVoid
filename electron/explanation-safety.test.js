const test = require('node:test')
const assert = require('node:assert/strict')
const ordinary = { kind: 'file', roleKind: 'application-cache', canDelete: true }
async function copy(raw, item = ordinary) {
  const { aiExplanationParts, cleaningConclusion } = await import('../src/utils/core-explanation.mjs')
  const parts = aiExplanationParts(raw)
  return { ...parts, conclusion: cleaningConclusion(item, parts.analysis + ' ' + parts.advice) }
}

test('Everyday uncertainty remains visible and cannot be rendered as a positive cleaning conclusion', async () => {
  const { corePurpose } = await import('../src/utils/core-explanation.mjs')
  for (const limit of ['能否重新生成还不清楚。', '目前还没确认具体用途。', '它的来源不明。',
    '具体内容未知。', '是否可以恢复还不知道。', '这疑似是应用的个人资料。', '还无法保证可以重新生成。']) {
    const raw = '这是应用保存的文件。它用于减少加载等待。' + limit + '清理结论：不再需要时可以清理。'
    const result = await copy(raw)
    assert.ok((result.analysis + result.advice).includes(limit), limit + ' must survive compaction')
    assert.match(result.conclusion, /^暂不建议清理/, limit)
    assert.ok(corePurpose('这是应用保存的文件。它用于减少加载等待。' + limit).includes(limit))
  }
})

test('AI safety guarantees cannot contradict the protected local conclusion in purpose or advice', async () => {
  const item = { roleKind: 'software-config', canDelete: false }
  for (const guarantee of ['删除后不会丢失设置，也不会影响软件启动。', '删除不会影响软件启动。',
    '移除后仍然可以正常使用软件。', '清理后会释放空间。']) {
    for (const label of ['', '清理结论：']) {
      const result = await copy('这是设置文件。' + label + guarantee, item)
      assert.equal(result.analysis, '这是设置文件。')
      assert.match(result.conclusion, /^不能直接清理/)
      assert.doesNotMatch(result.conclusion, /不会|仍然可以|释放空间/)
    }
  }
})

test('Conditional risks stay whole instead of leaving an incomplete condition in the purpose', async () => {
  for (const condition of ['如果没有可用备份', '没有备份时', '在没有备份的情况下', '若还需要这些资料']) {
    const risk = condition + '，删除后可能无法恢复。'
    for (const raw of ['这是资料。' + risk, '这是资料，' + risk]) {
      const result = await copy(raw, { roleKind: 'media-file', canDelete: true })
      assert.doesNotMatch(result.analysis, /如果|没有备份|若还需要/)
      assert.ok(result.advice.includes(risk), raw)
      assert.ok(result.conclusion.includes(risk), raw)
      assert.equal(result.conclusion.split(condition).length - 1, 1)
    }
  }
})

test('Removing a negated guarantee does not remove the adverse outcome after a contrast', async () => {
  const item = { roleKind: 'software-config', canDelete: false }
  for (const separator of ['，但', '，不过', '，但是']) {
    const result = await copy('这是设置文件。清理结论：删除后不会影响启动' + separator + '会丢失个人设置。', item)
    assert.doesNotMatch(result.conclusion, /不会影响/)
    assert.match(result.conclusion, /会丢失个人设置/)
  }
  const cautious = await copy('这是缓存。不能保证清理后不会丢失资料。')
  assert.match(cautious.conclusion, /^暂不建议清理/)
  assert.match(cautious.conclusion, /不能保证清理后不会丢失资料/)
})

test('Instructions cannot be adopted as advice, but their loss warning still prevents a permissive result', async () => {
  const warned = await copy('这是缓存。建议点击删除按钮后会丢失存档。')
  assert.doesNotMatch(warned.conclusion, /点击|按钮|回收站/)
  assert.match(warned.conclusion, /^暂不建议清理/)
  const safeName = await copy('“来源不明，不会影响”是软件的登记名称。它用来保存下载的图片。')
  assert.match(safeName.analysis, /“来源不明，不会影响”/)
  assert.match(safeName.conclusion, /^不再需要时可以清理/)
})

test('Scheduled and permanent cleanup copy does not claim metadata bytes are measured free space', async () => {
  const source = await require('node:fs/promises').readFile(require('node:path').join(__dirname, '../src/views/AdvancedView.vue'), 'utf8')
  assert.match(source, /累计整理/)
  assert.match(source, /移入回收站后仍占空间，不等于磁盘已释放容量/)
  assert.doesNotMatch(source, /累计释放|共释放/)
})
