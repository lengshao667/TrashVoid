const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { explainFile } = require('./file-explainer')
const { publicFeatures } = require('./ai-features')
const { createFileInspector } = require('./file-inspector')
const { createAiService } = require('../scripts/fixtures/legacy-ai-service.cjs')
const { readFolderOverview } = require('./folder-overview')
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-folder-qa-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return root
}
test('Public product-plus-directory aliases distinguish download, backup and temporary roles', () => {
  for (const [name, owner, role] of [
    ['BaiduNetdiskDownload', '百度网盘', 'personal-data'], ['BaiduNetdiskTmp', '百度网盘', 'temporary-directory-item'],
    ['Thunder Download', '迅雷', 'personal-data'], ['TDDownload', '迅雷', 'personal-data'],
    ['Quark_Download', '夸克网盘', 'personal-data'], ['AliyunDrive-Downloads', '阿里云盘', 'personal-data'],
    ['QQMusicCache', 'QQ 音乐', 'application-cache'], ['JianyingProBackup', '剪映专业版', 'backup-file']
  ]) {
    const target = `D:\\Test\\${name}`
    const result = explainFile({ path: target, type: 'folder' })
    assert.equal(result.owner, owner, name); assert.equal(result.kind, role, name)
    const features = publicFeatures(target, { type: 'folder' })
    assert.equal(features.software, owner); assert.notEqual(features.category, '未确定'); assert.equal(features.preserve, true)
  }
  assert.match(explainFile({ path: 'D:\\BaiduNetdiskDownload', type: 'folder' }).what, /百度网盘.*下载.*不是普通缓存/)
  assert.notDeepEqual(publicFeatures('D:\\BaiduNetdiskDownload', { type: 'folder' }), publicFeatures('D:\\Unknown', { type: 'folder' }))
})
test('Alias matching never swallows unrelated names, sensitive paths or more specific software', () => {
  for (const name of ['not-BaiduNetdiskDownload-copy', 'QuarkDownloadInvoices', 'td', 'myThunderDownload', 'CapcutStory']) {
    assert.equal(explainFile({ path: `D:\\Personal\\${name}`, type: 'folder' }).owner || '', '', name)
  }
  assert.equal(explainFile({ path: 'D:\\OneDrive\\BaiduNetdiskDownload', type: 'folder' }).kind, 'cloud-data')
  assert.equal(explainFile({ path: 'D:\\.ssh\\BaiduNetdiskDownload', type: 'folder' }).kind, 'security-data')
  assert.equal(explainFile({ path: 'D:\\Codex\\BaiduNetdiskDownload', type: 'folder' }).owner, '百度网盘')
  assert.equal(explainFile({ path: 'D:\\Steam\\Adobe Photoshop\\file.dat' }).owner, 'Adobe Photoshop')
  assert.equal(explainFile({ path: 'D:\\BaiduNetdiskDownload\\archive.zip', type: 'file' }).kind, 'archive')
})
test('Folder overview uses bounded top-level type counts without private names or content', async t => {
  const root = await fixture(t), folder = path.join(root, 'BaiduNetdiskDownload')
  await fs.mkdir(path.join(folder, 'private-directory'), { recursive: true })
  await fs.writeFile(path.join(folder, 'private-directory', 'secret-child.txt'), 'must not inspect recursively')
  await fs.writeFile(path.join(folder, 'private-salary.xlsx'), 'secret content')
  await fs.writeFile(path.join(folder, 'private-photo.jpg'), 'not a real image')
  const overview = await readFolderOverview(folder)
  assert.equal(overview.files, 2); assert.equal(overview.folders, 1); assert.equal(overview.partial, false)
  assert.doesNotMatch(JSON.stringify(overview), /private|salary|secret|\.xlsx|\.jpg/)
  assert.match(overview.summary, /按扩展名/)
  assert.equal((await readFolderOverview(folder, { maxEntries: 1 })).partial, true)
  assert.equal((await readFolderOverview(folder, { maxEntries: 3 })).partial, false)
  assert.equal((await readFolderOverview(folder, { maxDurationMs: -1 })).status, 'partial')
  const inspector = createFileInspector()
  const item = await inspector.inspect(folder, 1)
  assert.equal(item.canDelete, false); assert.equal(item.owner, '百度网盘')
  for (const role of ['cloud-data', 'security-data', 'account-data', 'chat-data', 'system-data']) assert.equal((await readFolderOverview(folder, { role })).status, 'skipped')
  const link = path.join(root, 'linked'); await fs.symlink(folder, link, 'junction')
  assert.equal((await readFolderOverview(link)).status, 'skipped')
  assert.equal((await readFolderOverview(path.join(link, 'private-directory'))).status, 'skipped')
  assert.equal((await readFolderOverview(path.join(root, 'missing'))).status, 'unreadable')
})
test('AI receives usable download purpose and anonymous statistics, not raw directory entries', async t => {
  const root = await fixture(t), folder = path.join(root, 'BaiduNetdiskDownload')
  await fs.mkdir(folder); await fs.writeFile(path.join(folder, 'private-name-SECRET.docx'), 'private content')
  let prompt
  const service = createAiService({ directory: path.join(root, 'settings'), encryption: {}, request: async (_c, _k, body) => {
    prompt = JSON.stringify(body)
    return { choices: [{ message: { content: '这是百度网盘的本地下载目录，不建议整夹删除。' } }] }
  } })
  await service.save({ provider: 'compatible', baseUrl: 'http://127.0.0.1:1/v1', model: 'fixture', enabled: true })
  const preview = await service.preview(folder)
  assert.equal(preview.software, '百度网盘'); assert.equal(preview.folderOverview.files, 1)
  assert.equal(preview.verifiedFormat, '不适用（文件夹）')
  await service.analyze(folder)
  assert.match(prompt, /百度网盘.*本地下载文件夹/); assert.match(prompt, /文档或表格/)
  assert.doesNotMatch(prompt, /private-name|SECRET|private content|folder-qa-|[CD]:\\/)
})
