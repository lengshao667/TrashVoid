import { plainLanguage, splitProtectedText } from './plain-language.mjs'
const legacyHandlingBoundary = /[，；。]\s*(?:不建议(?:直接|手动)?删除|建议(?:先)?(?:删除|保留)|删除前|处理前|先确认它|如果不打算继续下载|如果不需要用它排查|如果软件已经装好)/u
const comparable = value => String(value || '').replace(/[\s。；，,:：;]+/gu, '')
const uncertainMeaning = /(?:尚未|还未|还没|未能|没能|没法|还需|仍需|需要|无法|不能|尚不|并未|没有|不够).{0,12}(?:确认|确定|核实|核对|明确|保证|肯定|查明)|(?:未经|未)(?:确认|确定|核实|核对)|不(?:清楚|知道|明确|确定|肯定|详)|(?:用途|来源|内容|归属|作用|功能|状态).{0,12}(?:未知|不明|未明|不详)|推测|猜测|疑似|似乎|可能是|可能属于|大概是|或许是|冲突|不一致/u
const importantMeaning = /丢失|损坏|失效|冲突|不一致|聊天记录|存档|账号|密码|备份|无法(?:启动|打开|运行|使用|登录|恢复)|不能(?:启动|运行|确认|确定|核实)|(?:尚未|还未|未能|还需|仍需|需要|无法|尚不|并未|没有|不够).{0,12}(?:确认|确定|核实|核对|明确)|能否.{0,12}(?:生成|恢复)|是否.{0,12}(?:生成|恢复)/u
const concreteConsequence = /冲突|不一致|(?:删除|移除|清理|卸载)(?:后|会|可能|不)|(?:会|可能|将)(?:导致|造成|丢失|损坏|失效|重置|中断|缺少)|无法(?:启动|打开|运行|使用|登录|恢复)/u
const hasImportantMeaning = value => importantMeaning.test(value) || uncertainMeaning.test(value)
const adverseEffect = /冲突|不一致|丢失|失去|损坏|失效|重置|中断|缺少|无法|不能|影响|变慢|卡顿|重新下载|重新编译/u
const safetyGuarantee = /不会|不(?:影响|导致|造成|丢失|损坏|重置|失效|中断)|无(?:任何)?(?:风险|影响)|仍(?:然)?(?:可以|能)|照常|无需保留/u
function handlingBoundary(text) {
  let offset = 0
  for (const [index, part] of splitProtectedText(text).entries()) {
    const at = index % 2 ? -1 : part.search(legacyHandlingBoundary)
    if (at >= 0) return offset + at
    offset += part.length
  }
  return -1
}

// Lists show the purpose and handling separately. plainSummary remains a combined
// legacy/export field; only split that fallback when it has an explicit advice boundary.
export function purposeText(item = {}) {
  const explicit = item.purposeSummary || item.what || item.summary
  if (explicit) {
    const prefix = item.name && [item.name, `这是${item.name}`, `这是 ${item.name}`].find(value => explicit.startsWith(value))
    return prefix && plainLanguage(prefix) !== prefix ? prefix + plainLanguage(explicit.slice(prefix.length)) : plainLanguage(explicit)
  }
  const text = plainLanguage(item.plainSummary || '具体用途暂未确认。')
  const boundary = handlingBoundary(text)
  return boundary < 0 ? text : `${text.slice(0, boundary).replace(/[。\s]+$/u, '')}。`
}

export function handlingText(item = {}, purpose = purposeText(item)) {
  let text = plainLanguage(item.reason || item.impact || item.result || '')
  if (!text && item.plainSummary) {
    const legacy = plainLanguage(item.plainSummary)
    const boundary = handlingBoundary(legacy)
    if (boundary >= 0) text = legacy.slice(boundary + 1).trim()
  }
  // Old scan caches may still contain the former system-purpose paragraph as a reason.
  if (item.contentKind === 'system' || item.roleKind === 'system-data' || item.explanationKind === 'system-data') {
    text = text.replace(/^这是\s*Windows[^。]*，(请.+)$/u, '不要直接删除；$1')
  }
  const normalized = comparable(text)
  return normalized.length >= 12 && comparable(purpose).includes(normalized) ? '' : text
}

export function commonHandling(items = []) {
  const messages = items.map(item => handlingText(item))
  return messages.length && messages[0] && messages.every(text => comparable(text) === comparable(messages[0])) ? messages[0] : ''
}

export function explanationText(item = {}) {
  return [purposeText(item), handlingText(item)].filter(Boolean).join(' ')
}
// Keep a complete purpose sentence; never cut a safety condition halfway through.
export function corePurpose(value) {
  const text = String(value || '').trim().replace(/^\s*(?:用途|说明|解释)\s*[:：]\s*/, '')
  if (/^(?:官方资料|公开资料)[:：]/u.test(text)) {
    const sentences = text.match(/[^。！？\n]+[。！？]?/gu)?.map(sentence => sentence.trim()).filter(Boolean) || []
    const summary = sentences.slice(0, 2).join('')
    if (summary.length > 180) return ''
    return plainLanguage([summary, ...sentences.slice(2).filter(hasImportantMeaning)].join(''))
  }
  const sentences = text.match(/[^。！？\n]+[。！？]?/gu)?.map(sentence => sentence.trim()).filter(Boolean) || []
  const sentence = sentences[0] || ''
  if (sentence.length > 100) return ''
  const limits = sentences.slice(1).filter(hasImportantMeaning)
  return plainLanguage([sentence, ...limits].filter(Boolean).join(''))
}
export function coreAiPurpose(value, separateKeepAdvice = false) {
  const text = String(value || '').trim()
  if (!text || text.length > 600) return ''
  // The model's explicit summary is distinct from a public product introduction. Keep
  // everything in that summary, including a later sentence marking a guess or limitation.
  const summary = text.match(/(?:^|[。！？\n])\s*简单说(?:[，,:：]\s*|\s+)([\s\S]*)/u)
  const purpose = plainLanguage((summary ? summary[1] : text).trim())
  const result = separateKeepAdvice ? purpose.replace(/(?:^|[，；。])建议先保留[。]?$/u, '。') : purpose
  return /[\p{L}\p{N}]/u.test(result) ? result : ''
}
export const aiReferenceNote = '（AI 解释仅供参考）'

// New answers use the same three labels as the local explanation, so each part can be
// shown under its own heading. Older cached text has no labels and falls back to guessing.
export function labeledAiParts(value) {
  const text = String(value || '').trim()
  if (!text) return null
  const marks = [...text.matchAll(/(?:^|\n)\s*\*{0,2}\s*(是什么|删了会怎样|建议)\s*\*{0,2}\s*[:：]\s*/gu)]
  if (!marks.length) return null
  const sections = {}
  marks.forEach((mark, index) => {
    const start = mark.index + mark[0].length
    const end = index + 1 < marks.length ? marks[index + 1].index : text.length
    const body = text.slice(start, end).replace(/[（(]\s*(?:AI\s*解释)?仅供参考\s*[）)]/gu, '').trim()
    if (!sections[mark[1]]) sections[mark[1]] = body
  })
  const what = plainLanguage(sections['是什么'] || '')
  const impact = plainLanguage(sections['删了会怎样'] || '')
  const advice = plainLanguage(sections['建议'] || '')
  if (!what || !advice) return null
  return { analysis: what, impact, advice, note: aiReferenceNote }
}

// Model output and old cached paragraphs share one presentation rule. Protect names,
// quotes and paths while splitting; keep complete sentences rather than clipping risks.
export function aiExplanationParts(value, { fallbackAnalysis = '', fallbackAdvice = '' } = {}) {
  const raw = String(value || '').trim()
  if (!raw) return { analysis: '', impact: '', advice: '', note: '' }
  const labeled = labeledAiParts(raw)
  if (labeled) return labeled
  const protectedParts = []
  let masked = splitProtectedText(plainLanguage(raw)).map((part, index) => {
    if (index % 2) { protectedParts.push(part); return `\uFFF0${protectedParts.length - 1}\uFFF1` }
    return part.replace(/[（(]\s*(?:AI\s*解释)?仅供参考\s*[）)]/gu, '')
  }).join('')
  const restore = text => text.replace(/\uFFF0(\d+)\uFFF1/gu, (_, index) => protectedParts[Number(index)])
  const summary = masked.match(/(?:^|[。！？\n])\s*简单说(?:[，,:：]\s*|\s+)([\s\S]*)/u)
  masked = (summary ? summary[1] : masked).replace(/^\s*(?:分析|用途|解释)\s*[:：]\s*/u, '')
  const sentences = masked.match(/[^。！？\n]+[。！？]?/gu) || []
  const analysis = [], advice = []
  for (let sentence of sentences.map(text => text.trim()).filter(Boolean)) {
    let boundary = sentence.search(/(?:^|[，；])\s*(?:清理结论\s*[:：]|处理建议\s*[:：]|清理建议\s*[:：]|建议|不建议|不要|(?:删除|移除|清理|卸载)(?:会|可能|后|前|不)|先保留|先查看|先核对|确认[^。]{0,50}再(?:删除|处理|清理))/u)
    // Move a risk's preceding condition with it, not into the purpose as an orphan.
    if (boundary > 0) {
      const condition = sentence.slice(0, boundary).match(/(?:^|[，；])\s*(?:如果|若|当|除非|只有|在[^，；]{0,80}(?:时|前|后|情况下)|[^，；]{1,80}(?:时|情况下|前提下))[^，；]*$/u)
      if (condition) boundary = condition.index
    }
    if (boundary >= 0) {
      const suggestion = sentence.slice(boundary).replace(/^[，；]\s*/u, '').replace(/^(?:清理结论|处理建议|清理建议|建议)\s*[:：]\s*/u, '').replace(/^建议\s*/u, '')
      if (!advice.includes(suggestion)) advice.push(suggestion)
      sentence = sentence.slice(0, boundary).trim()
    }
    if (!sentence || /^\s*(?:以上(?:说明|解释|内容)|本次(?:说明|解释)|AI\s*解释)?仅供参考[。]?$/u.test(sentence)) continue
    if (concreteConsequence.test(sentence)) { if (!advice.includes(sentence)) advice.push(sentence); continue }
    if (sentence && !analysis.includes(sentence)) analysis.push(sentence)
  }
  let purpose = ''
  for (const sentence of analysis.slice(0, 2)) {
    const restored = restore(sentence)
    if ((purpose + restored).length > 100) break
    purpose += restored
  }
  if (!purpose) purpose = corePurpose(fallbackAnalysis) || '先查看本地用途说明。'
  for (const limit of analysis.filter(hasImportantMeaning)) {
    const restored = restore(limit)
    if (!purpose.includes(restored)) purpose += restored
  }
  if (/推测|猜测/u.test(raw) && !/可能|通常|一般|推测|猜测|从.*(?:名称|位置|路径)/u.test(purpose)) purpose = purpose.startsWith('这是') ? purpose.replace(/^这是/u, '这可能是') : `从名称或位置看，${purpose}`
  const suggestion = restore(advice.join('')).trim()
  return { analysis: purpose, impact: '', advice: suggestion.length <= 180 ? suggestion || fallbackAdvice :
    (fallbackAdvice || '暂不建议清理。') + '风险说明尚未完整展示，暂不建议清理。', note: aiReferenceNote }
}
export function coreAdvice(item = {}) {
  if (item.identityConflict || item.formatConflict) return '暂不建议清理，识别线索有冲突，具体用途仍需确认。'
  if (item.owner === 'Codex' && item.roleKind === 'archive' && item.canDelete !== true) return '暂不建议清理，下载或安装是否完成仍需确认。'
  if (item.kind === 'application' || item.itemType === 'app') return '不能直接清理，应用仍在使用时需要保留。'
  const protectedAdvice = {
    'cloud-data': '不能直接清理，删除可能同步影响云端文件。',
    'system-data': '不能直接清理，删除可能影响系统正常运行。',
    'security-data': '不能直接清理，删除可能导致无法登录、解锁或验证身份。',
    'account-data': '不能直接清理，可能丢失账号资料或登录状态。',
    'chat-data': '不能直接清理，可能丢失聊天记录或附件。',
    'game-save': '不能直接清理，删除会丢失游戏进度。',
    'software-config': '不能直接清理，删除可能重置设置或影响软件启动。',
    'software-plugin': '不能直接清理，删除可能让插件或附加功能失效。',
    'development-dependency': '不能直接清理，删除可能影响项目运行或丢失版本记录。',
    'development-data': '不能直接清理，可能丢失项目或模拟设备的数据。',
    'virtual-disk': '不能直接清理，可能丢失虚拟机里的系统、应用或资料。',
    'database': '不能直接清理，可能丢失数据或软件的运行状态。',
    'research-data': '暂不建议清理，可能丢失数据集、实验记录或分析结果。',
    'medical-data': '不能直接清理，可能丢失检查记录或检测数据。',
    'program-resource': '不能直接清理，删除可能导致软件缺少功能或无法运行。',
    'executable': '不能直接清理，删除可能导致所属应用无法启动。',
    'license-data': '不能直接清理，会丢失许可证和版权说明。'
  }
  const role = item.roleKind || item.explanationKind
  if (protectedAdvice[role]) return protectedAdvice[role]
  if (item.kind === 'folder') return '暂不建议整夹清理，里面可能有仍需要的内容。'
  if (item.canDelete !== true) return role === 'unknown' || !role
    ? '暂不建议清理，具体用途或处理条件尚未确认。'
    : '不能直接清理，当前文件仍受保护或处理条件未满足。'
  if (role === 'backup-file') return '原资料完整且不再需要这份备份时可以清理。'
  if (role === 'partial-download') return '下载任务已结束且不再需要时可以清理，会丢失已下载的内容。'
  if (role === 'installer') return '安装完成且不再需要安装包时可以清理，需要时可能要重新下载。'
  if (['crash-dump', 'trace-log', 'log-file'].includes(role)) return '不再需要排查问题时可以清理，会失去这份故障记录。'
  if (role === 'shader-cache') return '不再需要时可以清理，之后可能重新生成，首次使用时可能短暂变慢。'
  return '不再需要时可以清理，清理会移除这份文件。'
}

// This is a displayed suitability conclusion, never an authority to mutate a file.
export function cleaningConclusion(item = {}, aiAdvice = '') {
  let conclusion = coreAdvice(item)
  const text = splitProtectedText(String(aiAdvice || '')).filter((_, index) => index % 2 === 0).join(' ')
  if (item.canDelete === true && !/^(?:不能|暂不)/u.test(conclusion) &&
      (/暂不|不建议|不可|不宜|不应|不能(?:直接|安全|手动)?(?:清理|删除|移除)|先保留|优先保留|还有.*风险/u.test(text) || uncertainMeaning.test(text))) conclusion = '暂不建议清理，相关用途或风险还需要确认。'
  let omittedRisk = false
  const details = text.split(/[。！？\n；]/u).flatMap(value => value.split(/(?:，\s*)?(?:但是|不过|然而|但)/u)).map(value => value.trim()).filter(value => {
    if (!concreteConsequence.test(value) || !adverseEffect.test(value)) return false
    if (safetyGuarantee.test(value) && !uncertainMeaning.test(value)) return false
    if (/点击|右键|执行|运行命令|移入回收站|通过.{0,25}(?:功能|管理)|使用.{0,20}(?:工具|卸载)/u.test(value)) { omittedRisk = true; return false }
    return true
  })
  if (omittedRisk && !/^(?:不能|暂不)/u.test(conclusion)) conclusion = '暂不建议清理，处理风险还需要确认。'
  for (const detail of [...new Set(details)]) {
    if (!comparable(conclusion).includes(comparable(detail))) conclusion += detail + '。'
  }
  return conclusion.length <= 400 ? conclusion : coreAdvice(item) + '另有未完整展示的风险，暂不建议清理。'
}

export function shortLocalSentence(value, fallback = '') {
  return String(value || fallback).trim().split(/(?<=[。！？])|[\r\n]/u)[0]
}

export function localRecognitionBasis(item = {}, category = null) {
  if (category) return '按清理规则和扫描到的位置判断。'
  if (item.kind === 'application') return '根据 Windows 登记的应用信息判断。'
  if (item.signatureStatus === 'verified' && item.formatLabel) return `根据本机核实的${item.formatLabel}格式判断。`
  if (item.path) return '根据名称和所在位置判断。'
  return '目前只有本地识别线索。'
}
