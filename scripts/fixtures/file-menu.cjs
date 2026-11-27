async function fileMenu(page, container) {
  const trigger = container.locator('.file-action-trigger').first()
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click()
  const id = await trigger.getAttribute('aria-controls')
  const menu = page.locator('[id="' + id + '"]')
  await menu.waitFor({ state: 'visible' })
  await page.waitForFunction(id => { const el = document.getElementById(id)?.closest('.file-action-popover'); return el && Number(getComputedStyle(el).opacity) >= .99 }, id)
  return menu
}
async function fileAction(page, container, name) {
  const direct = container.getByRole('button', { name, exact: true }).first()
  if (await direct.isVisible()) { await direct.click(); return }
  const menu = await fileMenu(page, container)
  await menu.getByRole('button', { name, exact: true }).click()
  await menu.waitFor({ state: 'hidden' })
}
async function localRecognition(page, container, label = '识别') {
  await fileAction(page, container, label)
  const dialog = page.getByRole('dialog', { name: '文件识别', exact: true })
  await dialog.locator('.local-heading').waitFor()
  return dialog
}
async function aiRecognition(page, container, label = '识别') {
  const local = await localRecognition(page, container, label)
  return local.getByRole('region', { name: 'AI 助手识别', exact: true })
}
module.exports = { fileMenu, fileAction, localRecognition, aiRecognition }
