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
  for (const file of ['components/ApplicationManager.vue', 'components/FileInspector.vue', 'components/ApplicationUninstallDialog.vue', 'components/UninstallResiduePanel.vue', 'components/ResidueRecoveryDialog.vue', 'views/SearchView.vue', 'views/SpaceView.vue', 'views/LeftoversView.vue']) {
    const source = await read('src/' + file)
    assert.match(source, /import FileActionMenu from /, file)
    assert.match(source, /<FileActionMenu\b[\s\S]*?<\/FileActionMenu>/, file)
  }
  // Large-file rows share the menu and only enable the recycle action for verified candidates.
  // Duplicate copy rows remain read-only. The separate group action handles extra copies.
  const advanced = await read('src/views/AdvancedView.vue')
  const largeMenu = advanced.match(/<FileActionMenu :context="f\.(?:name|path)">[\s\S]*?<\/FileActionMenu>/)?.[0] || ''
  assert.match(largeMenu, /showItemLocation\(f\.path\).*LocalExplainButton/)
  assert.match(largeMenu, /v-if="f\.canDelete"[^>]*:disabled="!largeToken \|\| !!deletingLarge"[^>]*@click="removeLargeFile\(f\)"/)
  assert.match(advanced, /await confirmFileTrash\(item\)[\s\S]*?largeToken\.value !== token[\s\S]*?await window\.trashVoidAPI\.trashLargeFile\(token, item\.id\)/)
  assert.match(advanced, /<FileActionMenu :context="copy\.path"><el-button size="small" @click="showItemLocation\(copy\.path\)">位置<\/el-button><LocalExplainButton :path="copy\.path" label="识别" \/><\/FileActionMenu>/, 'copy rows keep the option menu with location and recognition only')
  const { onboardingSteps } = await import('../src/data/onboarding.mjs')
  assert.equal(onboardingSteps().some(step => step.target === 'actions'), false, 'the shared option menu is no longer explained as a separate tour page')
})

test('Duplicate rows keep the option menu and one explicit group deletion', async () => {
  const source = await read('src/views/AdvancedView.vue')
  const copies = source.slice(source.indexOf('<el-radio-group v-if="expandedDuplicateIds'), source.indexOf('</el-radio-group>'))
  assert.match(copies, /@click="showItemLocation\(copy\.path\)">位置/)
  assert.match(copies, /<LocalExplainButton :path="copy\.path" label="识别" \/>/)
  assert.doesNotMatch(copies, /removeDuplicateGroup|删除其余副本/, 'a single copy row cannot delete the whole group')
  assert.equal((source.match(/@click="removeDuplicateGroup\(d\)"/g) || []).length, 1, 'only the group row deletes extra copies')
  assert.match(source, /duplicateKeepPaths\.value\[group\.id\] !== keepPath/)
  assert.match(source, /\(group\.count \|\| group\.files\.length\) - 1/)
  assert.doesNotMatch(source, /清理其余副本/)
  const { onboardingSteps } = await import('../src/data/onboarding.mjs')
  assert.equal(onboardingSteps().some(step => step.target === 'duplicates'), false, 'duplicate files live inside the space page now')
  assert.match(onboardingSteps().find(step => step.target === 'space').text, /重复文件.*大文件/)
})
