const test = require('node:test')
const assert = require('node:assert/strict')
const { describeSoftwarePurpose } = require('./software-purpose')

test('Known software is described by purpose rather than discovery source', () => {
  const examples = [
    [{ name: 'Steam', executablePath: 'D:\\Steam\\Steam.exe' }, 'game-platform', '游戏平台'],
    [{ name: 'Microsoft Office 家庭和学生版 2021 - zh-cn' }, 'office', '办公软件'],
    [{ name: '剪映专业版', executablePath: 'C:\\Users\\u\\AppData\\Local\\JianyingPro\\JianyingPro.exe' }, 'video-editor', '视频剪辑'],
    [{ name: '网易云音乐' }, 'music-platform', '音乐平台'],
    [{ name: 'Google Chrome' }, 'browser', '浏览器'],
    [{ name: '微信' }, 'communication', '聊天'],
    [{ name: '微信开发者工具' }, 'development', '开发工具']
  ]

  for (const [input, category, wording] of examples) {
    const result = describeSoftwarePurpose(input)
    assert.equal(result.purposeCategory, category)
    assert.match(result.purposeSummary, new RegExp(wording))
    assert.doesNotMatch(result.purposeSummary, /快捷方式|系统安装记录/)
  }
})

test('WPS product names are recognized without treating a .wps folder suffix as software', () => {
  assert.equal(describeSoftwarePurpose({ name: 'WPS Office' }).purposeCategory, 'office')
  assert.notEqual(describeSoftwarePurpose({ name: 'archive.wps' }).purposeCategory, 'office')
})

test('Recognized maintenance and development components get direct function explanations', () => {
  const examples = [
    ['Microsoft Update Health Tools', /Windows 更新维护组件/],
    ['PunkBuster Services', /反作弊或安全组件/],
    ['vs_CoreEditorFonts', /开发环境组件/],
    ['Windows SDK AddOn', /程序开发、调试或构建/],
    ['Microsoft Windows Application Compatibility Fix Database', /兼容性/]
  ]
  for (const [name, wording] of examples) assert.match(describeSoftwarePurpose({ name }).purposeSummary, wording)
})

test('Vendor services and components expose their concrete function', () => {
  assert.match(describeSoftwarePurpose({ name: 'Adobe Genuine Service (AGS)' }).purposeSummary, /定期验证 Adobe 应用授权状态/)
  assert.match(describeSoftwarePurpose({ name: 'AdobeGCClient' }).purposeSummary, /授权验证和正版状态检查/)
  assert.match(describeSoftwarePurpose({ name: 'AcmeUpdater.exe' }).purposeSummary, /检查、下载或安装软件更新/)
  assert.match(describeSoftwarePurpose({ name: 'AcmeCodec.dll' }).purposeSummary, /音视频编解码/)
})

test('Recognized application catalog entries get direct function explanations', () => {
  const examples = [
    ['Maxon Cinema 4D 2024', /三维建模/],
    ['MySQL Server 8.0', /数据库/],
    ['Git', /版本控制/],
    ['ComfyUI', /AI 创作/],
    ['Clash Verge', /网络代理/],
    ['Wallpaper Engine：壁纸引擎', /动态桌面壁纸/]
    ,['豆包', /AI 对话/], ['英特尔(R) 无线 Bluetooth(R)', /系统或软件运行组件/], ['NVIDIA PhysX 系统软件 9.26.0703', /系统或软件运行组件/]
  ]
  for (const [name, wording] of examples) assert.match(describeSoftwarePurpose({ name }).purposeSummary, wording)
})

test('Expanded application rules describe concrete roles across major domains', () => {
  const examples = [
    ['Adobe Photoshop', /修图、合成/],
    ['Visual Studio Code', /编写、调试和管理代码项目/],
    ['Python 3.13', /运行 Python 程序/],
    ['Node.js', /运行 JavaScript 程序/],
    ['PostgreSQL', /保存、查询或管理有固定格式的数据/],
    ['Docker Desktop', /独立环境/],
    ['Unity Hub', /制作游戏/],
    ['WinSCP', /SFTP/],
    ['Tailscale', /虚拟局域网/],
    ['Notion', /记录资料、沟通协作/],
    ['FL Studio', /录音、编曲、混音/],
    ['AnyDesk', /远程查看、控制/]
  ]
  for (const [name, wording] of examples) assert.match(describeSoftwarePurpose({ name }).purposeSummary, wording)
})

test('Second application expansion covers hardware, safety, productivity and operations', () => {
  const examples = [
    ['MSI Afterburner', /监控、调节显卡/],
    ['CrystalDiskInfo', /硬件型号、温度、健康状态/],
    ['Macrium Reflect', /创建备份、制作系统的完整副本/],
    ['Synology Drive', /同步和备份文件/],
    ['KeePass', /保存、生成和填写账号密码/],
    ['ABBYY FineReader', /扫描件或图片中识别文字/],
    ['DeepL', /翻译文本、文档或网页/],
    ['QuickBooks', /记账、财务核算/],
    ['Zotero', /学习资料、论文文献/],
    ['Arduino IDE', /单片机、开发板或嵌入式设备/],
    ['Terraform', /部署云资源、自动执行构建/]
  ]
  for (const [name, wording] of examples) assert.match(describeSoftwarePurpose({ name }).purposeSummary, wording)
})

test('A program inside a game library is recognized as a game', () => {
  const result = describeSoftwarePurpose({
    name: 'Unknown Adventure',
    executablePath: 'D:\\SteamLibrary\\steamapps\\common\\Unknown Adventure\\game.exe'
  })
  assert.equal(result.purposeCategory, 'game')
  assert.match(result.purposeSummary, /游戏/)
})

test('Unknown software stays honest without falling back to shortcut wording', () => {
  const result = describeSoftwarePurpose({ name: 'Acme Product 42' })
  assert.equal(result.purposeCategory, 'software')
  assert.match(result.purposeSummary, /暂时无法准确判断具体用途/)
  assert.doesNotMatch(result.purposeSummary, /快捷方式|便携程序|系统安装记录/)
})

test('Specific program identity wins over a game platform parent directory', () => {
  assert.equal(describeSoftwarePurpose({ name: '绝区零', executablePath: 'D:\\ZenlessZoneZero Game\\ZenlessZoneZero.exe' }).purposeCategory, 'game')
  assert.equal(describeSoftwarePurpose({ name: '霍格沃茨之遗', executablePath: 'D:\\Steam\\steamapps\\common\\Hogwarts Legacy\\HogwartsLegacy.exe' }).purposeCategory, 'game')
  assert.equal(describeSoftwarePurpose({ name: 'Unknown Adventure', executablePath: 'D:\\Steam\\steamapps\\common\\Adventure\\play.exe' }).purposeCategory, 'game')
  assert.equal(describeSoftwarePurpose({ name: 'OBS Studio', executablePath: 'D:\\Games\\obs64.exe' }).purposeCategory, 'recording')
  assert.equal(describeSoftwarePurpose({ name: 'OriginPro 2025' }).purposeCategory, 'science')
  assert.equal(describeSoftwarePurpose({ name: 'Steam' }).purposeCategory, 'game-platform')
  assert.equal(describeSoftwarePurpose({ name: 'Unknown Tool', publisher: 'Tencent Steam Epic Games' }).purposeCategory, 'utility')
})
