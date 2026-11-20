async function revealWorkspaceTools(page) {
  const tools = page.locator('.workspace-tools')
  if (await tools.count() && await tools.getAttribute('open') === null) await tools.locator('summary').click()
}
module.exports = { revealWorkspaceTools }
