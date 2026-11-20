const test = require('node:test')
const assert = require('node:assert/strict')
test('Core purpose shows one complete sentence, rejects excessively long answers instead of clipping', async () => {
  const { corePurpose } = await import('../src/utils/core-explanation.mjs')
  assert.equal(corePurpose('用途：这是百度网盘的下载文件夹。当前层有两个文件夹。未读取正文。'), '这是百度网盘的下载文件夹。')
  assert.equal(corePurpose('这是什么\n统计信息'), '这是什么')
  assert.equal(corePurpose('字'.repeat(101)), '')
  assert.equal(corePurpose(null), '')
})
test('Compact handling advice retains essential protection without exposing evidence', async () => {
  const { coreAdvice } = await import('../src/utils/core-explanation.mjs')
  assert.match(coreAdvice({ kind: 'folder' }), /暂不建议整夹清理/)
  assert.match(coreAdvice({ kind: 'folder', roleKind: 'cloud-data' }), /同步.*云端/)
  assert.match(coreAdvice({ roleKind: 'game-save' }), /丢失游戏进度/)
  assert.match(coreAdvice({ roleKind: 'partial-download', canDelete: true }), /任务已结束/)
  assert.match(coreAdvice({ roleKind: 'unknown', canDelete: false }), /暂不建议清理/)
  assert.match(coreAdvice({ canDelete: true }), /不再需要时可以清理/)
})

test('Automatic AI summaries preserve the file role, guess label and uncertainty', async () => {
  const { coreAiPurpose } = await import('../src/utils/core-explanation.mjs')
  for (const opening of ['公开资料显示，这是截图软件。', '公开资料：这是截图软件。', '官方资料说明，这是截图软件。']) {
    const result = coreAiPurpose(`${opening}简单说，这个文件最可能是截图工具的临时资料。这是根据目录结构做出的推测，具体用途尚未确认。`)
    assert.match(result, /这个文件最可能/)
    assert.match(result, /推测/)
    assert.match(result, /尚未确认/)
    assert.doesNotMatch(result, /这是截图软件/)
    assert.doesNotMatch(result, /简单说/)
  }
  assert.match(coreAiPurpose('它可能是工具留下的数据。仅依据目录名称推测，尚未确认。'), /推测/)
  assert.equal(coreAiPurpose('字'.repeat(601)), '')
})

test('AI explanations read naturally and cached lead-ins do not return', async () => {
  const { coreAiPurpose } = await import('../src/utils/core-explanation.mjs')
  const purpose = '这是 JavaScript 运行环境的配套文件夹，用来保存程序、资源或数据；具体作用还需核对。'
  for (const prefix of ['简单说，', '简单说：', '简单说, ', '简单说 ']) assert.equal(coreAiPurpose(prefix + purpose), purpose)
  assert.equal(coreAiPurpose(purpose), purpose)
  assert.equal(coreAiPurpose('简单说话工具是本机应用，具体用途尚未确认。'), '简单说话工具是本机应用，具体用途尚未确认。')
  assert.equal(coreAiPurpose('“简单说，工具”是它的登记名称。'), '“简单说，工具”是它的登记名称。')
})

test('AI copy separates purpose and advice and consolidates generic disclaimers', async () => {
  const { aiExplanationParts } = await import('../src/utils/core-explanation.mjs')
  const raw = 'CrashDumps 通常是存放程序崩溃记录的文件夹。' +
    '当某个软件发生意外崩溃时，系统或软件本身可能会把崩溃瞬间的内存状态记录下来，并存放在这里，以便技术人员以后分析故障原因，同时检查各个线程以及相关程序的运行状态。' +
    '目前还不能确认这个文件夹具体属于哪个软件。虽然名字叫 CrashDumps，但目前也不能确认里面的具体内容。' +
    '建议优先保留，不要直接删除，以免丢失排查故障的线索。（仅供参考，请以软件实际功能为准）'
  const result = aiExplanationParts(raw)
  assert.match(result.analysis, /^CrashDumps 通常是存放程序崩溃记录的文件夹。/)
  assert.match(result.analysis, /不能确认.*属于哪个软件/)
  assert.match(result.analysis, /不能确认.*具体内容/)
  assert.equal(result.advice, '优先保留，不要直接删除，以免丢失排查故障的线索。')
  assert.equal(result.note, '（AI 解释仅供参考）')
  assert.doesNotMatch(result.analysis + result.advice, /分析各个|内存状态|仅供参考/)
})

test('AI compaction keeps guesses and concrete loss warnings, never cuts a risky suggestion', async () => {
  const { aiExplanationParts } = await import('../src/utils/core-explanation.mjs')
  const guess = aiExplanationParts('这是工具留下的数据。仅依据目录名称推测，具体用途尚未确认。建议先保留。')
  assert.match(guess.analysis, /可能|推测|从名称或位置看/)
  const warning = aiExplanationParts('这是模拟器的虚拟存储卡。删除会丢失里面的聊天记录、照片和存档。建议先备份。')
  assert.match(warning.analysis, /虚拟存储卡/)
  assert.match(warning.advice, /丢失.*聊天记录.*照片.*存档/)
  assert.match(warning.advice, /先备份/)
  const long = aiExplanationParts('这是资料文件。建议' + '确认原资料完整并做好备份之后'.repeat(20) + '再处理。', { fallbackAdvice: '删除可能丢失资料，先保留。' })
  assert.match(long.advice, /删除可能丢失资料.*风险说明尚未完整展示.*暂不建议清理/)
})

test('AI summary leaves quoted identities and dotted paths intact, and never repeats the reference note', async () => {
  const { aiExplanationParts } = await import('../src/utils/core-explanation.mjs')
  const result = aiExplanationParts('“目前不能确认，建议保留”是工具的登记名称。建议先核对。\n（AI 解释仅供参考）\n（仅供参考，请以实际为准）')
  assert.match(result.analysis, /“目前不能确认，建议保留”是工具的登记名称/)
  assert.equal(result.advice, '先核对。')
  assert.equal(result.note, '（AI 解释仅供参考）')
  const location = aiExplanationParts('它位于 C:\\Apps\\Example.v2\\file.name，属于程序资料。\n建议先保留。')
  assert.ok(location.analysis.includes('C:\\Apps\\Example.v2\\file.name'))
  assert.deepEqual(aiExplanationParts(''), { analysis: '', impact: '', advice: '', note: '' })
})

test('AI answers with the three labels show what, consequence and advice under their own headings', async () => {
  const { aiExplanationParts } = await import('../src/utils/core-explanation.mjs')
  const result = aiExplanationParts('是什么：这是 Chrome 的网页缓存，用来让网页下次打开更快。\n' +
    '删了会怎样：网页下次打开会慢一点；登录状态和收藏夹不受影响。\n' +
    '建议：可以清理。清完下次打开网页会稍微慢一点。\n（AI 解释仅供参考）')
  assert.match(result.analysis, /^这是 Chrome 的网页缓存/)
  assert.match(result.impact, /登录状态和收藏夹不受影响/)
  assert.match(result.advice, /^可以清理/)
  assert.equal(result.note, '（AI 解释仅供参考）')
  assert.doesNotMatch(result.analysis + result.impact + result.advice, /仅供参考/)
  const bold = aiExplanationParts('**是什么：**这是 Adobe 软件用到的程序组件。\n**删了会怎样：**依赖它的软件可能打不开。\n**建议：**别手动删，用软件自己的卸载。')
  assert.match(bold.analysis, /Adobe/)
  assert.match(bold.impact, /可能打不开/)
  assert.match(bold.advice, /别手动删/)
  const partial = aiExplanationParts('是什么：暂时看不出它是干什么用的。\n建议：先别删，可以用 AI 认一下。')
  assert.equal(partial.impact, '')
  assert.match(partial.advice, /先别删/)
})

test('AI summary uses a local purpose fallback rather than displaying an unbroken long paragraph', async () => {
  const { aiExplanationParts } = await import('../src/utils/core-explanation.mjs')
  const result = aiExplanationParts('它保存' + '程序运行时需要的文件和数据'.repeat(80) + '。建议先保留。', { fallbackAnalysis: '这是程序崩溃后留下的故障记录。' })
  assert.equal(result.analysis, '这是程序崩溃后留下的故障记录。')
  assert.equal(result.advice, '先保留。')
})

test('Unknown attribution remains visible instead of being mistaken for a generic disclaimer', async () => {
  const { aiExplanationParts } = await import('../src/utils/core-explanation.mjs')
  const result = aiExplanationParts('它用来保存程序崩溃时的故障记录。这个文件夹目前无法确认属于哪个软件。建议仅在不再排查故障时处理。')
  assert.equal(result.analysis, '它用来保存程序崩溃时的故障记录。这个文件夹目前无法确认属于哪个软件。')
  assert.equal(result.advice, '仅在不再排查故障时处理。')
})

test('A later concrete identity conflict survives summary compaction as advice, not a generic disclaimer', async () => {
  const { aiExplanationParts } = await import('../src/utils/core-explanation.mjs')
  const result = aiExplanationParts('这是程序配套的文件。它用来提供界面资源。产品名称与真实文件格式不一致，来源仍需核对。建议先保留。')
  assert.match(result.advice, /产品名称与真实文件格式不一致/)
  assert.match(result.advice, /先保留/)
})
