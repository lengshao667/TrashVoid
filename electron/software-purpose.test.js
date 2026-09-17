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
