const test = require('node:test')
const assert = require('node:assert/strict')
const { plainFileCopy, plainImpact, plainAdvice } = require('./plain-file-copy')
const { explainFile } = require('./file-explainer')

test('Deletable files answer the consequence first and the advice second', () => {
  const copy = plainFileCopy({ kind: 'installer', canDelete: true })
  assert.match(copy.impact, /重装/)
  assert.match(copy.advice, /装好/)
  assert.doesNotMatch(copy.impact, /建议|请|先别/)
})

test('Blocked files never tell the user they can be cleaned', () => {
  const cache = plainFileCopy({ kind: 'browser-cache', canDelete: false, contentKind: 'cache' })
  assert.match(cache.advice, /日常清理/)
  assert.doesNotMatch(cache.advice, /可以清/)

  const system = plainFileCopy({ kind: 'system-data', canDelete: false, contentKind: 'system' })
  assert.match(system.advice, /Windows/)
  assert.doesNotMatch(system.advice, /可以清/)
})

test('An unknown file points at AI recognition, not at a location lookup', () => {
  const copy = plainFileCopy({ kind: 'unknown', canDelete: false, contentKind: 'unknown' })
  assert.match(copy.advice, /先别删/)
  assert.match(copy.advice, /AI 进一步识别/)
  assert.doesNotMatch(copy.advice, /查看位置|查找位置/)
  assert.match(copy.impact, /说不准/)
})

test('Unlisted kinds derive a consequence from the explanation without repeating its advice', () => {
  const impact = plainImpact({ kind: 'mail-data', result: '这是邮件数据。删除前请确认已有备份。' })
  assert.equal(impact, '这是邮件数据。')
  assert.equal(plainImpact({ kind: 'mail-data', result: '' }), '现在还说不准删了会有什么后果。')
  assert.equal(plainAdvice({ kind: 'personal-data', canDelete: true }), '别整夹删。先打开看看里面有什么，再挑不需要的。')
})

test('Every curated consequence stays free of advice wording', () => {
  const kinds = ['browser-cache', 'shader-cache', 'temporary-file', 'thumbnail-cache', 'installer', 'crash-dump',
    'partial-download', 'backup-file', 'archive', 'document', 'media-file', 'executable', 'program-resource',
    'software-config', 'system-data', 'unknown', 'folder']
  for (const kind of kinds) {
    const impact = plainImpact({ kind })
    assert.ok(impact.length > 6, `${kind} needs a consequence`)
    assert.doesNotMatch(impact, /建议|请|先别|别删/u, `${kind} must not carry advice`)
  }
})

test('The dialog copy agrees with what the explainer says the file is', () => {
  const explanation = explainFile({ path: 'D:\\Misc\\a7f21c9b.dat' })
  const copy = plainFileCopy({ ...explanation, canDelete: false, contentKind: 'unknown' })
  assert.match(explanation.what, /看不出/)
  assert.match(copy.impact, /说不准/)
  assert.match(copy.advice, /AI 进一步识别/)
})

test('Media copy names what is actually lost, not "photos or videos" for every file', () => {
  const audio = plainFileCopy({ kind: 'media-file', what: '音频或音乐', canDelete: true })
  assert.match(audio.impact, /录音或音乐/)
  assert.doesNotMatch(audio.impact, /照片/)
  assert.match(audio.advice, /听一遍/)
  const video = plainFileCopy({ kind: 'media-file', what: '视频', canDelete: true })
  assert.match(video.impact, /这个视频/)
  const photo = plainFileCopy({ kind: 'media-file', what: '图片', canDelete: true })
  assert.match(photo.impact, /这张图片/)
})

test('Your own media inside a software folder is not answered with "uninstall the app"', () => {
  const copy = plainFileCopy({ kind: 'media-file', what: '音频或音乐', canDelete: false, contentKind: 'application' })
  assert.match(copy.advice, /日常清理/)
  assert.doesNotMatch(copy.advice, /卸载/)
})
