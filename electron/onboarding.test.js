const test = require('node:test')
const assert = require('node:assert/strict')
test('Onboarding describes individual functions naturally and preserves the overview screens', async () => {
  const { onboardingSteps } = await import('../src/data/onboarding.mjs')
  const fresh = onboardingSteps(), ready = onboardingSteps({scanReady:true,quickCleanAvailable:true})
  assert.deepEqual(fresh.map(step=>step.target),['welcome','drive','scan','space','monitor','apps','leftovers','inspect','search','recycle','settings','more'])
  assert.equal(fresh.find(step=>step.target==='drive').text,'这里选择要查看的磁盘，切换磁盘不会自动扫描。')
  assert.match(fresh.find(step=>step.target==='scan').text,/快速审查.*能安全清理的缓存.*确认清理.*一次处理.*需要权限.*跳过/)
  assert.equal(fresh.find(step=>step.target==='scan').title,'日常清理')
  assert.match(fresh.find(step=>step.target==='space').text,/开始统计.*文件大小分布.*点击图块/)
  assert.match(fresh.find(step=>step.target==='space').text,/开始统计.*文件大小分布.*点击路径.*重复文件.*大文件.*导出报告/)
  assert.match(fresh.find(step=>step.target==='apps').text,/电脑上的应用和占用空间.*卸载也在这/)
  assert.match(fresh.find(step=>step.target==='leftovers').text,/应用卸载后.*缓存.*日志.*空目录.*不会自动删除.*勾选/s)
  assert.deepEqual(ready,fresh)
  assert.deepEqual(onboardingSteps({driveAvailable:false}),fresh)
  assert.match(fresh.find(step=>step.target==='inspect').text,/文件和文件夹.*用途.*大小.*删除后.*影响.*保留/)
  assert.match(fresh.find(step=>step.target==='settings').text,/开启定期审查.*设定的时间.*检查后自动退出.*确认后才处理文件.*配置 AI.*看文件和应用的用途.*空间提醒/)
  assert.doesNotMatch(fresh.find(step=>step.target==='settings').text,/搜索结果更准确|保证准确|全部缓存/)
  assert.doesNotMatch(fresh.find(step=>step.target==='settings').text,/新手指引|重新观看/)
  assert.doesNotMatch(fresh.map(step=>step.text).join(' '),/程序自身信息|配套文件|安装记录|核对原名|更新标记|关闭再开启|从大到小|按用途分类|按你的|按建议|新增|改进方案/)
  assert.ok(fresh.every(step=>step.text.length<140),'instructions stay short and task-focused')
  assert.equal(fresh.filter(step=>!step.overview).length,11)
  assert.ok(fresh.filter(step=>!step.overview).every(step=>!/[；;]/.test(step.text)),'individual feature descriptions avoid semicolons')
})

test('The guide starts with a short reference-only disclaimer and an optional recommended order', async () => {
  const { onboardingSteps } = await import('../src/data/onboarding.mjs')
  const intro = onboardingSteps()[0]
  assert.equal(intro.target, 'welcome'); assert.equal(intro.overview, true); assert.equal(intro.ordered, true)
  assert.match(intro.text, /用途说明.*AI 解释.*只是参考.*不准确或不完整.*自己确认.*拿不准.*先保留.*备份/)
  assert.equal(intro.routesTitle, '推荐使用顺序')
  assert.deepEqual(intro.routes.map(route=>route.entry), ['新手指引','设置 → 智能解释','日常清理','工具 → 更多 → 冷门技巧'])
  assert.match(intro.routes[0].text, /先看完.*每个功能.*怎么用/)
  assert.match(intro.routes[1].goal, /可选/)
  assert.match(intro.routes[1].text, /配 AI.*可能收费.*免费的配置教程.*不配置.*本地说明/)
  assert.match(intro.routes[2].text, /日常清理.*确认清理.*需要权限.*跳过/)
  assert.match(intro.routes[3].text, /Windows 自带清理.*迁移文件.*管理磁盘空间/)
  assert.match(intro.note, /按需要选择.*不必每一步/)
  assert.ok(intro.routes.every(route=>route.text.length<100))
  assert.doesNotMatch(JSON.stringify(intro), /免除责任|不承担任何责任|同意.*删除|自动配置|授权.*AI/)
  assert.deepEqual(onboardingSteps({scanReady:true,quickCleanAvailable:true,driveAvailable:false})[0], intro)
})

test('The last page points at the less-used tools and stays hands-off', async () => {
  const { onboardingSteps } = await import('../src/data/onboarding.mjs')
  const steps = onboardingSteps(), more = steps.at(-1)
  assert.equal(more.target, 'more'); assert.equal(more.title, '更多')
  assert.equal(more.routes, undefined, 'one sentence is enough for this page')
  assert.match(more.text, /重看新手指引.*恢复记录.*微信和 QQ 缓存教程.*冷门技巧/)
  assert.ok(more.text.length < 140)
  assert.equal(steps.at(-2).target, 'settings')
})

test('Disk monitoring explains explicit same-folder comparisons without retired background promises', async () => {
  const { onboardingSteps } = await import('../src/data/onboarding.mjs')
  const monitor = onboardingSteps().find(step => step.target === 'monitor')
  assert.equal(monitor.title, '磁盘监管')
  assert.match(monitor.text,/增加.*增加的时间段.*检查整个磁盘.*记录一次现状.*再检查.*对比出.*多出了什么/)
  assert.doesNotMatch(monitor.text,/开启.*自动记录|后台设置|调间隔/)
  const fs = require('node:fs/promises'), path = require('node:path')
  const nav = await fs.readFile(path.join(__dirname, '../src/components/WorkspaceNav.vue'), 'utf8')
  assert.match(nav, /key: 'monitor', label: '磁盘监管'/)
  assert.match(nav, /:data-guide="\['space', 'monitor',/)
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
