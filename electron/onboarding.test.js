const test = require('node:test')
const assert = require('node:assert/strict')
test('The guide gives a recommended order and puts the optional tool pages before settings', async () => {
  const { onboardingSteps } = await import('../src/data/onboarding.mjs')
  const steps = onboardingSteps()
  assert.deepEqual(steps.map(step => step.target), ['welcome','scan','apps','leftovers','monitor','more','tools','space','search','inspect','recycle','settings'])
  assert.equal(steps[0].title, '推荐使用顺序')
  assert.deepEqual(steps[0].routes.map(route => route.entry), ['日常清理','应用和卸载残留','更多 → 冷门技巧'])
  assert.match(steps[0].text, /删除或卸载前请自己确认/)
  assert.ok(steps.every(step => step.text.length <= (step.target === "settings" ? 180 : 120)))
  assert.match(steps.find(step => step.target === 'scan').text, /AI 发现垃圾/)
  assert.match(steps.find(step => step.target === 'more').text, /开机启动项.*Windows.*Steam.*微信.*QQ/)
  assert.match(steps.find(step => step.target === 'settings').text, /AI 发现垃圾/)
  assert.deepEqual(steps.filter(step => step.tool).map(step => step.title), steps.find(step => step.target === 'tools').routes.map(route => route.entry))
})
test('The manual guide launcher only exists in More and not in settings', async () => {
  const fs = require('node:fs/promises')
  const path = require('node:path')
  const read = relative => fs.readFile(path.join(__dirname, '..', relative), 'utf8')
  const [more, settings, app] = await Promise.all([read('src/views/MoreView.vue'), read('src/views/AdvancedView.vue'), read('src/App.vue')])
  assert.equal((more.match(/>新手指引<\/button>/g) || []).length, 1)
  assert.match(more, /emit\('guide'\)/)
  assert.doesNotMatch(settings, /新手指引|replay-guide/)
  assert.doesNotMatch(app, /@replay-guide/)
  assert.match(app, /<MoreView[^>]*@guide="replayGuide"/)
})
test('Guide placement stays inside small windows and avoids the target when space permits', async () => {
  const { guidePosition } = await import('../src/utils/guide-position.mjs')
  for (const viewport of [{width:960,height:600},{width:1180,height:900},{width:390,height:600}]) {
    for (const box of [
      {left:10,top:50,right:58,bottom:80},
      {left:viewport.width*.55,top:120,right:viewport.width-20,bottom:viewport.height-80},
      {left:20,top:viewport.height-56,right:70,bottom:viewport.height-16}
    ]) {
      const {card,highlight,arrow}=guidePosition(box,viewport,240)
      assert.ok(card.left>=16 && card.top>=16 && card.left+card.width<=viewport.width-16 && card.top+240<=viewport.height-16)
      assert.ok(highlight.left>=0 && highlight.top>=0 && highlight.left+highlight.width<=viewport.width && highlight.top+highlight.height<=viewport.height)
      if(arrow) assert.ok(card.left+card.width<=highlight.left || card.left>=highlight.left+highlight.width || card.top+240<=highlight.top || card.top>=highlight.top+highlight.height)
    }
    const missing=guidePosition(null,viewport,240)
    assert.equal(missing.arrow,null); assert.equal(missing.highlight,null)
    const overview=guidePosition(null,viewport,900,520)
    assert.equal(overview.card.width,Math.min(520,viewport.width-32))
    assert.equal(overview.card.top,16)
    assert.equal(overview.highlight,null);assert.equal(overview.arrow,null)
  }
})
