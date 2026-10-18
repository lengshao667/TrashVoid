const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const read = relative => fs.readFile(path.join(__dirname, '..', relative), 'utf8')

test('File action popovers keep asynchronous children mounted and retain the existing slot actions', async () => {
  const source = await read('src/components/FileActionMenu.vue')
  assert.match(source, /:persistent="true"/)
  assert.match(source, /:popper-style="visible/)
  assert.match(source, /<slot\s*\/>/)
  assert.match(source, /placement="bottom-start"/)
  assert.match(source, /aria-expanded="visible"/)
  assert.match(source, /:aria-controls="panelId"/)
  assert.match(source, /<span>选项<\/span>/)
  assert.doesNotMatch(source, /trashVoidAPI|v-if="visible"|v-show="visible"/)
})

test('Every active file operation surface reuses the same menu component', async () => {
  for (const file of ['components/ApplicationManager.vue', 'components/FileInspector.vue', 'components/ApplicationUninstallDialog.vue', 'components/UninstallResiduePanel.vue', 'components/ResidueRecoveryDialog.vue', 'views/SearchView.vue', 'views/SpaceView.vue', 'views/AdvancedView.vue', 'views/CleanupView.vue', 'views/ResultView.vue', 'views/LeftoversView.vue']) {
    const source = await read('src/' + file)
    assert.match(source, /import FileActionMenu from /, file)
    assert.match(source, /<FileActionMenu\b[\s\S]*?<\/FileActionMenu>/, file)
  }
  const { onboardingSteps } = await import('../src/data/onboarding.mjs')
  assert.match(onboardingSteps().find(step => step.target === 'actions').text, /文件操作.*选项/)
})

test('Duplicate summary and expanded copy menus share the keep-one delete action', async () => {
  const source = await read('src/views/AdvancedView.vue')
  const copies = source.slice(source.indexOf('<el-radio-group v-if="expandedDuplicateIds'), source.indexOf('</el-radio-group>'))
  assert.match(copies, /<FileActionMenu[\s\S]*?@click="removeDuplicateGroup\(d\)"[^>]*>删除其余副本/)
  assert.match(copies, /duplicateDeleteReason\(d\)/)
  assert.equal((source.match(/@click="removeDuplicateGroup\(d\)"/g) || []).length, 2)
  assert.match(source, /duplicateKeepPaths\.value\[group\.id\] !== keepPath/)
  assert.match(source, /\(group\.count \|\| group\.files\.length\) - 1/)
  assert.doesNotMatch(source, /清理其余副本/)
  const { onboardingSteps } = await import('../src/data/onboarding.mjs')
  assert.match(onboardingSteps().find(step => step.target === 'duplicates').text, /保留一份.*其余.*副本.*移入回收站/)
})
