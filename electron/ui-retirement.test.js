const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
test('retired overview and category pages stay deleted and unreferenced', async () => {
  for (const name of ['OverviewView.vue', 'CategoryDetailView.vue']) {
    await assert.rejects(fs.access(path.join(root, 'src/views', name)), error => error.code === 'ENOENT', name + ' must stay deleted')
  }
  async function walk(directory) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const filename = path.join(directory, entry.name)
      if (entry.isDirectory()) await walk(filename)
      else if (/\.(?:vue|mjs|js)$/u.test(entry.name)) {
        const source = await fs.readFile(filename, 'utf8')
        assert.doesNotMatch(source, /(?:from\s*|import\s*\()\s*['"][^'"]*(?:OverviewView|CategoryDetailView)/u, filename)
        assert.doesNotMatch(source, /import\.meta\.glob\([^)]*views[^)]*\*/u, filename)
      }
    }
  }
  await walk(path.join(root, 'src'))
})
test('the moved residue feature has one page, and the retired whole-folder deletion API remains closed', async () => {
  const app = await fs.readFile(path.join(root, 'src/App.vue'), 'utf8')
  const more = await fs.readFile(path.join(root, 'src/views/MoreView.vue'), 'utf8')
  const advanced = await fs.readFile(path.join(root, 'src/views/AdvancedView.vue'), 'utf8')
  assert.match(app, /view === 'leftovers'/u)
  assert.doesNotMatch(more, /emit\('feature', 'leftovers'\)/u)
  assert.doesNotMatch(advanced, /active === 'leftovers'/u)
  const main = await fs.readFile(path.join(root, 'electron/main.js'), 'utf8')
  const start = main.indexOf("ipcMain.handle('trashvoid:trash-leftover'")
  assert.ok(start >= 0)
  const next = main.indexOf('\nipcMain.handle(', start + 1)
  const retired = main.slice(start, next < 0 ? undefined : next)
  assert.match(retired, /throw new Error/u)
  assert.doesNotMatch(retired, /trashItem\(|trashExplicitFiles\(|trashReviewedItems\(/u)
})
