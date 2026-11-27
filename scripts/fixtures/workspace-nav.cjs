async function revealWorkspaceTools(page) {
  const tools = page.locator('.workspace-tools')
  if (await tools.count() && await tools.getAttribute('open') === null) await tools.locator('summary').click()
}
async function clickWorkspaceTool(page, name) {
  await revealWorkspaceTools(page)
  await page.locator('.workspace-tools').getByRole('button', { name, exact: true }).click()
}
module.exports = { revealWorkspaceTools, clickWorkspaceTool }
