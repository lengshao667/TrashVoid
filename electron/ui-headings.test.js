const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const source = name => fs.readFile(path.join(__dirname, '../src', name), 'utf8')

test('current workspace headings have no descriptive subtitle or old-description fallback', async () => {
  for (const name of ['views/DashboardView.vue', 'views/SpaceView.vue', 'views/LeftoversView.vue', 'views/MoreView.vue', 'views/CleanupView.vue', 'views/AdvancedView.vue', 'views/SearchView.vue', 'components/ApplicationManager.vue']) {
    const text = await source(name)
    const headings = text.match(/<header\b[^>]*workspace-heading[^>]*>[\s\S]*?<\/header>/gu) || []
    assert.ok(headings.length, name)
    assert.ok(headings.every(header => !/<p\b/u.test(header)), name)
  }
  const advanced = await source('views/AdvancedView.vue')
  assert.doesNotMatch(advanced, /pageDescription|\{\{\s*f\.desc\s*\}\}/u)
  const inspector = await source('components/FileInspector.vue')
  assert.doesNotMatch(inspector, /<h2 id="inspector-title">[\s\S]*?<p>[\s\S]*?<\/div>/u)
})

test('heading simplification keeps actionable errors, privacy tutorials and deletion protections', async () => {
  const space = await source('views/SpaceView.vue')
  assert.match(space, /已停止，只显示部分结果/u)
  assert.match(space, /统计不完整，只显示已读到的内容/u)
  assert.match(space, /停止统计/u)
  assert.match(await source('views/AdvancedView.vue'), /永久删除后不能从回收站恢复/u)
  assert.match(await source('views/LeftoversView.vue'), /存档、聊天记录和个人设置默认保留/u)
  assert.match(await source('components/AiSettings.vue'), /GLM_RECOMMENDATION.steps|所选.*收费/u)
})

test('per-file residue deletion reuses the reviewed ID API and checks the preview after confirmation', async () => {
  const text = await source('components/UninstallResiduePanel.vue')
  assert.match(text, /clean\(\[item\.id\], true\)/u)
  assert.match(text, /token !== props\.preview\.token/u)
  assert.match(text, /disposed \|\| token !== props\.preview\.token/u)
  assert.match(text, /chosen\.some\(item => !item\.selectable/u)
  assert.match(text, /api\.cleanUninstallResidue\(token, ids\)/u)
  assert.doesNotMatch(text, /trashLeftover|trashInspectedFile|unlink|deleteFile/u)
  assert.match(text, /confirmFileTrash\(chosen\[0\]/u)
  assert.match(text, /cancelButtonText: '取消'/u)
  assert.match(text, /emit\('rescan'\)/u)
})

test('space recommendation menus are unified and kept paths have a separate line', async () => {
  const text = await source('views/SpaceView.vue')
  assert.doesNotMatch(text, /位置与处理影响|advice-details|advice-detail-body|detail-actions/u)
  assert.match(text, /advice-kept-ident\{display:flex;flex-direction:column/u)
  assert.match(text, /advice-kept-ident \.data-path\{display:block/u)
  assert.match(text, /class="advice-kept-ident"[\s\S]*?locate\(item\)/u)
  assert.match(text, /confirmFileTrash\(item,/u)
  const confirmation = await fs.readFile(path.join(__dirname, '../src/utils/file-actions.mjs'), 'utf8')
  assert.match(confirmation, /paragraph\('目标：', copy\.name\)/u)
  assert.match(confirmation, /paragraph\('位置：', copy\.path\)/u)
  assert.match(confirmation, /paragraph\('影响：', copy\.impact\)/u)
})
