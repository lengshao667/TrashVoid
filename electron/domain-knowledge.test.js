const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { explainFile, buildPlainSummary } = require('./file-explainer')
const { translateTechnicalName } = require('./local-terms')
const { createFileInspector } = require('./file-inspector')
const { explainAdvancedFile } = require('./advanced-tools')
const { publicFeatures } = require('./ai-features')
const { zip } = require('../scripts/fixtures/signatures.cjs')

test('Representative files across twelve domains have useful offline explanations', () => {
  const cases = [
    ['World.umap', 'design-project', /Unreal Engine.*关卡/],
    ['camera.mxf', 'media-file', /专业音视频/],
    ['Session.aup3', 'design-project', /Audacity.*编辑工程/],
    ['surface.ktx2', 'media-file', /纹理/],
    ['Scene.usdz', 'design-project', /USD.*场景/],
    ['Plan.vsdx', 'design-project', /Visio.*流程图/],
    ['component.cjs', 'development-source', /JavaScript/],
    ['dataset.npz', 'research-data', /NumPy.*矩阵/],
    ['board.kicad_pcb', 'design-project', /KiCad.*电路板/],
    ['map.gpkg', 'research-data', /地理.*位置/],
    ['scan.nii.gz', 'medical-data', /NIfTI.*医学影像/],
    ['capture.pcapng', 'security-data', /抓包.*敏感通信/]
  ]
  for (const [name, kind, phrase] of cases) {
    const result = explainFile({ path: `D:\\Work\\${name}`, type: 'file' })
    assert.equal(result.kind, kind, name); assert.match(result.what, phrase, name)
    assert.equal(result.preserve, true, name)
    assert.doesNotMatch(buildPlainSummary(result, 'safe'), /放心删|建议删除，需要时会自动生成/)
  }
})

test('Same extension uses software context and otherwise keeps ambiguity explicit', () => {
  const pairs = [
    ['D:\\MATLAB\\sample.mat', 'research-data', /变量.*矩阵/], ['D:\\Unity\\Assets\\sample.mat', 'design-project', /Unity 材质/],
    ['D:\\IBM\\SPSS\\sample.sav', 'research-data', /SPSS 统计/], ['D:\\Games\\SaveGames\\sample.sav', 'game-save', /存档/],
    ['D:\\Blender\\sample.abc', 'design-project', /Alembic/], ['D:\\MuseScore\\sample.abc', 'design-project', /ABC 文字乐谱/],
    ['D:\\QGIS\\sample.gpx', 'research-data', /GPS/], ['D:\\Guitar Pro\\sample.gpx', 'design-project', /乐谱/],
    ['D:\\BDMV\\STREAM\\00001.ts', 'media-file', /传输流/], ['D:\\Project\\file.ts', 'development-source', /源代码/],
    ['D:\\GIMP\\brush.gbr', 'design-project', /笔刷/], ['D:\\KiCad\\board.gbr', 'design-project', /制造图层/]
  ]
  for (const [target, kind, phrase] of pairs) {
    const result = explainFile({ path: target, type: 'file' })
    assert.equal(result.kind, kind, target); assert.match(result.what, phrase, target)
  }
  for (const ext of ['mat', 'abc', 'map', 'pub', 'pdb', 'gpx', 'shx', 'nc', 'las', 'fit', 'gbr', 'mdd', 'dsf']) {
    const result = explainFile({ path: `D:\\Unclassified\\a.${ext}`, type: 'file' })
    assert.equal(result.kind, 'unknown', ext); assert.ok(result.confidence <= 0.5, ext)
  }
})

test('Offline translations explain professional directories without an AI call', () => {
  for (const [name, phrase] of [['Footage', /拍摄素材/], ['Textures', /贴图/], ['Checkpoints', /检查点/], ['Stems', /分轨/], ['LUTs', /调色表/], ['Toolpaths', /刀具路径/], ['DerivedDataCache', /派生数据缓存/], ['医学影像', /医学影像/]]) {
    const result = explainFile({ path: `D:\\Work\\${name}`, type: 'folder' })
    assert.match(result.what, phrase, name); assert.equal(result.preserve, true)
  }
  assert.equal(translateTechnicalName('D:\\MaterialTextures', 'folder').text, '材质、贴图')
  assert.equal(translateTechnicalName('D:\\rendersnapshots', 'folder').text, '渲染、快照')
  assert.equal(translateTechnicalName('D:\\JohnTextures', 'folder'), null)
  const translatedTemp = explainFile({ path: 'C:\\Users\\sample\\AppData\\Local\\Temp\\MaterialTextures', type: 'folder' })
  assert.match(translatedTemp.what, /材质、贴图/); assert.equal(translatedTemp.kind, 'unknown'); assert.equal(translatedTemp.preserve, true)
  assert.equal(explainFile({ path: 'D:\\Work\\archive.s', type: 'folder' }).kind, 'unknown')
  assert.equal(explainFile({ path: 'D:\\Work\\assets.png', type: 'folder' }).kind, 'unknown')
})

test('Protected contexts win over translated words and domain formats', () => {
  for (const [target, kind] of [
    ['D:\\.ssh\\textures.mxf', 'security-data'], ['D:\\xwechat_files\\scan.dcm', 'chat-data'],
    ['D:\\OneDrive\\World.umap', 'cloud-data'], ['D:\\Game\\SaveGames\\sample.npz', 'game-save'],
    ['C:\\Windows\\System32\\sample.uasset', 'system-data']
  ]) assert.equal(explainFile({ path: target, type: 'file' }).kind, kind, target)
  const json = JSON.stringify(publicFeatures('C:\\Users\\private-user\\secret-customer\\JohnTextureCache.ktx2', { type: 'file' }))
  assert.doesNotMatch(json, /private-user|secret-customer|JohnTextureCache|John/)
  const fields = publicFeatures('D:\\MaterialTextures', { type: 'folder' })
  assert.deepEqual(fields.translatedNameClues.map(clue => clue.meaning), ['材质', '贴图'])
})

test('Recognizing additional formats does not grant deletion permission or inspect clinical content', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-domain-safety-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const inspector = createFileInspector({ trashItem: async () => assert.fail('must remain protected') })
  for (const name of ['world.uasset', 'scene.usdz', 'video.mxf', 'board.kicad_pcb', 'scan.nii.gz', 'training.npz']) {
    const target = path.join(root, name)
    await fs.writeFile(target, name.endsWith('npz') ? zip('weights.npy') : 'isolated fixture')
    const item = await inspector.inspect(target, 1)
    assert.equal(item.canDelete, false, name); assert.equal(item.risk, 'forbidden', name)
    assert.equal(explainAdvancedFile(target).risk, 'forbidden', name)
    await assert.rejects(inspector.trash(item.id, 1))
    if (name === 'scan.nii.gz') assert.equal(item.signatureStatus, 'skipped')
    if (name === 'training.npz') { assert.equal(item.roleKind, 'research-data'); assert.equal(item.formatKind, 'archive') }
  }
})
