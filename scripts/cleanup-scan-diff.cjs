// Offline diagnostics only. Never open, inspect or delete the files named by rows.
const fs = require('node:fs/promises')
const path = require('node:path')

const decisions = new Set(['candidate', 'preserved', 'unmatched', 'unreadable'])
function fileKey(value) {
  if (typeof value !== 'string' || !value || /[\0\r\n]/.test(value)) throw Error('每项必须提供完整文件路径。')
  let target = value.replaceAll('/', '\\')
  if (target.startsWith('\\\\.\\')) throw Error('不接受设备路径。')
  if (/^\\\\\?\\UNC\\/i.test(target)) target = '\\\\' + target.slice(8)
  else if (target.startsWith('\\\\?\\')) target = target.slice(4)
  if (!/^[a-z]:\\/i.test(target) && !/^\\\\[^\\]+\\[^\\]+\\.+/.test(target)) throw Error('只接受绝对 Windows 文件路径，不接受相对路径。')
  const normalized = path.win32.normalize(target)
  if (normalized === path.win32.parse(normalized).root || normalized.endsWith('\\') || /[?*]/.test(normalized)) throw Error('清单需要逐文件路径，不能使用磁盘根目录或通配符。')
  return normalized.toLowerCase()
}
function bytesText(value) {
  if (value == null || value === '') return null
  if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)) throw Error('字节数必须是精确非负整数，大整数请写成十进制字符串。')
  if (!/^[0-9]+$/.test(String(value))) throw Error('字节数不能使用 KB、MB、GB 或四舍五入后的显示值。')
  return BigInt(value).toString()
}
function strings(value) {
  if (value == null || value === '') return []
  const rows = Array.isArray(value) ? value : [value]
  if (!rows.every(row => typeof row === 'string')) throw Error('类别、规则编号和原因必须是文字或文字数组。')
  return [...new Set(rows.filter(Boolean))].sort()
}
function modifiedTime(value) {
  if (value == null || value === '') return null
  const numeric = typeof value === 'number' || (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value))
  if (!numeric && !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(value)) throw Error('修改时间需要带时区的 ISO 时间，或毫秒时间戳。')
  const time = numeric ? Number(value) : Date.parse(value)
  if (!Number.isFinite(time) || !Number.isFinite(new Date(time).getTime())) throw Error('修改时间无效。')
  return time
}
function indexManifest(manifest) {
  if (!manifest || !Array.isArray(manifest.files)) throw Error('清单必须包含 files 数组。')
  const rows = new Map(), duplicates = []
  for (const input of manifest.files) {
    if (!input || typeof input !== 'object') throw Error('文件记录无效。')
    const key = fileKey(input.path), decision = input.decision || 'candidate'
    if (!decisions.has(decision)) throw Error('未知判定：' + decision)
    const row = { path: input.path, bytes: bytesText(input.bytes), decision, mtimeMs: modifiedTime(input.mtimeMs),
      categories: strings(input.categories ?? input.category), ruleIds: strings(input.ruleIds ?? input.ruleId), reasons: strings(input.reasons ?? input.reason) }
    const previous = rows.get(key)
    if (previous) {
      // Do not choose a convenient version of a changing or contradictory file.
      for (const field of ['bytes', 'decision', 'mtimeMs']) {
        if (previous[field] != null && row[field] != null && previous[field] !== row[field]) throw Error('同一路径记录冲突（' + field + '）：' + row.path)
        if (previous[field] == null) previous[field] = row[field]
      }
      for (const field of ['categories', 'ruleIds', 'reasons']) previous[field] = strings([...previous[field], ...row[field]])
      duplicates.push({ path: row.path, ruleIds: row.ruleIds })
    } else rows.set(key, row)
  }
  return { rows, duplicates }
}
function totals(index) {
  let count = 0, bytes = 0n, unknownBytes = 0
  for (const row of index.rows.values()) if (row.decision === 'candidate') {
    count++
    if (row.bytes == null) unknownBytes++
    else bytes += BigInt(row.bytes)
  }
  return { candidateFiles: count, knownCandidateBytes: bytes.toString(), unknownBytes, exactCandidateBytes: unknownBytes ? null : bytes.toString(), duplicateRows: index.duplicates.length }
}
function compareManifests(reference, tv) {
  const left = indexManifest(reference), right = indexManifest(tv)
  const common = [], referenceOnly = [], tvOnly = [], sizeDifferences = [], categoryDifferences = [], decisionDifferences = [], changedTimes = []
  let unknownSizePairs = 0, unknownCategoryPairs = 0
  for (const key of [...new Set([...left.rows.keys(), ...right.rows.keys()])].sort()) {
    const a = left.rows.get(key), b = right.rows.get(key)
    if (a?.decision === 'candidate' && b?.decision === 'candidate') {
      common.push({ reference: a, tv: b })
      if (a.bytes == null || b.bytes == null) unknownSizePairs++
      else if (a.bytes !== b.bytes) sizeDifferences.push({ path: b.path, referenceBytes: a.bytes, tvBytes: b.bytes })
      if (!a.categories.length || !b.categories.length) unknownCategoryPairs++
      else if (JSON.stringify(a.categories) !== JSON.stringify(b.categories)) categoryDifferences.push({ path: b.path, reference: a.categories, tv: b.categories })
    } else if (a?.decision === 'candidate') referenceOnly.push({ file: a, tvObservation: b || null })
    else if (b?.decision === 'candidate') tvOnly.push({ file: b, referenceObservation: a || null })
    if (a && b && a.decision !== b.decision) decisionDifferences.push({ path: b.path, reference: a.decision, tv: b.decision, referenceReasons: a.reasons, tvReasons: b.reasons })
    if (a?.mtimeMs != null && b?.mtimeMs != null && a.mtimeMs !== b.mtimeMs) changedTimes.push({ path: b.path, reference: a.mtimeMs, tv: b.mtimeMs })
  }
  const contextFields = ['scope', 'permissions', 'options', 'measurement', 'sampleId']
  const context = contextFields.map(field => ({ field, reference: reference.context?.[field] ?? null, tv: tv.context?.[field] ?? null }))
  for (const item of context) item.status = item.reference == null || item.tv == null ? 'unknown' : JSON.stringify(item.reference) === JSON.stringify(item.tv) ? 'same' : 'different'
  return { schemaVersion: 1, kind: 'TV-cleanup-file-diff', generatedAt: new Date().toISOString(),
    notice: '这是清单一致性比较，不是删除安全证明。双方独有项都需要核对，不能自动认定漏扫或误删。路径按 Windows 不区分大小写比较，同名不同目录不合并，硬链接不同路径不合并。',
    referenceSource: reference.source || null, tvSource: tv.source || null, context,
    comparableContext: context.every(item => item.status === 'same') && !changedTimes.length && !sizeDifferences.length && reference.source?.partial !== true && tv.source?.partial !== true,
    summary: { reference: totals(left), tv: totals(right), common: common.length, referenceOnly: referenceOnly.length, tvOnly: tvOnly.length,
      sizeDifferences: sizeDifferences.length, categoryDifferences: categoryDifferences.length, decisionDifferences: decisionDifferences.length, changedTimes: changedTimes.length, unknownSizePairs, unknownCategoryPairs },
    duplicates: { reference: left.duplicates, tv: right.duplicates }, common, referenceOnly, tvOnly, sizeDifferences, categoryDifferences, decisionDifferences, changedTimes }
}

function parseCsv(text) {
  const rows = [], row = []; let field = '', quoted = false, closed = false
  const pushField = () => { row.push(field); field = ''; closed = false }
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { field += '"'; i++ }
      else if (char === '"') { quoted = false; closed = true }
      else field += char
    } else if (char === ',') pushField()
    else if (char === '\n' || char === '\r') { pushField(); rows.push(row.splice(0)); if (char === '\r' && text[i + 1] === '\n') i++ }
    else if (char === '"') { if (field || closed) throw Error('CSV 引号格式错误。'); quoted = true }
    else { if (closed) throw Error('CSV 引号后出现多余字符。'); field += char }
  }
  if (quoted) throw Error('CSV 引号未闭合。')
  if (field || row.length || closed) { pushField(); rows.push(row) }
  return rows
}
const headers = { path: 'path', 'full path': 'path', '完整路径': 'path', '路径': 'path', bytes: 'bytes', 'size (bytes)': 'bytes', '字节数': 'bytes', category: 'category', '类别': 'category', decision: 'decision', '判定': 'decision', ruleid: 'ruleId', '规则编号': 'ruleId', reason: 'reason', '原因': 'reason', mtimems: 'mtimeMs', '修改时间': 'mtimeMs' }
async function loadManifest(filename) {
  const text = (await fs.readFile(filename, 'utf8')).replace(/^\uFEFF/, '')
  if (path.extname(filename).toLowerCase() === '.csv') {
    const [head, ...data] = parseCsv(text), columns = head?.map(name => headers[name.trim().toLowerCase()]) || []
    if (!columns.includes('path')) throw Error('CSV 缺少完整路径列 Path。')
    if (new Set(columns.filter(Boolean)).size !== columns.filter(Boolean).length) throw Error('CSV 包含重复字段列。')
    const files = data.filter(row => row.some(Boolean)).map(row => {
      if (row.length !== head.length) throw Error('CSV 行的列数与表头不一致。')
      return Object.fromEntries(columns.flatMap((key, i) => key ? [[key, row[i]]] : []))
    })
    return { source: { name: path.basename(filename), format: 'normalized-csv' }, files }
  }
  const parsed = path.extname(filename).toLowerCase() === '.jsonl'
    ? text.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line)) : JSON.parse(text)
  return Array.isArray(parsed) ? { files: parsed } : parsed
}

function cleanupSource(scan, format) {
  const statistics = scan.cleanupScanStats || []
  const truncations = scan.cleanupScanTruncations || []
  const readStatus = scan.cleanupReadStatus || null
  return { name: 'TrashVoid', format, statistics, truncations, readStatus,
    partial: scan.partial === true || truncations.length > 0
      || statistics.some(row => row.unreadableCount > 0 || row.omittedFiles > 0)
      || readStatus?.enumerationComplete === false || readStatus?.unreadable > 0 }
}
function legacyManifest(scan) {
  if (!Array.isArray(scan.cleanupGroups)) throw Error('需要包含 cleanupGroups 的 TV 扫描结果，不能把全盘文件清单当作垃圾清单。')
  const { localReviewReason } = require('../electron/cleanup-semantic-guard')
  const files = []
  for (const group of scan.cleanupGroups) for (const item of group.items || []) {
    const risk = item.risk || group.key, target = item.path || item.root
    if (item.itemKind !== 'file') continue
    const reason = localReviewReason({ ...item, path: target })
    files.push({ path: target, bytes: item.bytes, mtimeMs: item.mtimeMs, category: item.ruleCategory || item.ruleLabel,
      ruleId: item.ruleId, decision: ['safe', 'caution'].includes(risk) && !reason ? 'candidate' : 'preserved', reason: reason || (risk === 'forbidden' ? '系统保护' : '' ) })
  }
  return { source: cleanupSource(scan, 'legacy-cleanup'), context: scan.context, files }
}
async function tvManifest(scan) {
  const plan = scan.indexedCleanup
  if (!plan) return legacyManifest(scan)
  if (!Array.isArray(plan.rules) || typeof plan.filename !== 'string') throw Error('索引清理记录缺少规则或记录路径。')
  const { cleanupSummary, cleanupPage } = require('../electron/indexed-cleanup')
  const summary = cleanupSummary(plan.filename, plan.rules), files = []
  for (const group of summary.groups) {
    let offset = 0
    while (offset < group.count) {
      const page = cleanupPage(plan.filename, plan.rules, group.key, offset, null, false)
      if (!page.items.length) throw Error('清理记录分页中断，不能导出部分清单。')
      for (const item of page.items) files.push({ path: item.path, bytes: item.bytes, mtimeMs: item.mtimeMs, ruleId: item.ruleId,
        category: item.ruleCategory || item.ruleLabel, decision: 'candidate' })
      offset += page.items.length
    }
  }
  return { source: { ...cleanupSource(scan, 'indexed-cleanup'),
    note: '包含所有风险组的候选，不等于默认勾选项。保留或未匹配文件不在这份候选清单中。' }, context: scan.context, files }
}
async function main(args) {
  const options = {}
  for (let i = 0; i < args.length; i += 2) {
    if (!['--tv', '--tv-scan', '--reference', '--out'].includes(args[i]) || !args[i + 1] || args[i + 1].startsWith('--') || options[args[i]]) throw Error('参数无效。')
    options[args[i]] = args[i + 1]
  }
  if ((Boolean(options['--tv']) === Boolean(options['--tv-scan'])) || !options['--reference'] || !options['--out']) throw Error('用法：node scripts/cleanup-scan-diff.cjs (--tv 清单.json | --tv-scan TV扫描结果.json) --reference 对照清单.json或.csv --out 新报告.json')
  const tv = options['--tv-scan'] ? await tvManifest(JSON.parse(await fs.readFile(options['--tv-scan'], 'utf8'))) : await loadManifest(options['--tv'])
  const report = compareManifests(await loadManifest(options['--reference']), tv)
  // Never overwrite an input, a previous report, or an existing linked target.
  await fs.writeFile(options['--out'], JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  return report.summary
}
if (require.main === module) main(process.argv.slice(2)).then(summary => console.log(JSON.stringify(summary, null, 2))).catch(error => { console.error(error.message); process.exitCode = 1 })
module.exports = { fileKey, compareManifests, loadManifest, tvManifest, parseCsv, main }
