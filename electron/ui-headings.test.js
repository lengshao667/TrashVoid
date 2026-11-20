const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const source = name => fs.readFile(path.join(__dirname, '../src', name), 'utf8')

test('current workspace headings have no descriptive subtitle or old-description fallback', async () => {
  for (const name of ['views/DashboardView.vue', 'views/SpaceView.vue', 'views/LeftoversView.vue', 'views/MoreView.vue', 'views/AdvancedView.vue', 'views/SearchView.vue', 'components/ApplicationManager.vue']) {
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
  assert.match(await source('components/AiSettings.vue'), /GLM_RECOMMENDATION\.baseUrl|没有 API/u)
})

test('residue rows offer only location and recognition, and the selection bar does the deleting', async () => {
  const text = await source('components/UninstallResiduePanel.vue')
  assert.match(text, /locatePath\(item\.target\)/u)
  assert.match(text, /<LocalExplainButton size="small" :path="item\.target" label="识别"/u)
  assert.match(text, /@click="clean\(\)">清理所选/u)
  assert.doesNotMatch(text, /confirmFileTrash|notifyTrashed/u)
  assert.match(text, /token !== props\.preview\.token/u)
  assert.match(text, /chosen\.some\(item => !item\.selectable\)/u)
  assert.match(text, /api\.cleanUninstallResidue\(token, ids\)/u)
  assert.doesNotMatch(text, /trashLeftover|trashInspectedFile|unlink|deleteFile/u)
  assert.match(text, /confirmButtonText: '确认清理'/u)
  assert.match(text, /cancelButtonText: '取消'/u)
  assert.match(text, /emit\('rescan'\)/u)
})
