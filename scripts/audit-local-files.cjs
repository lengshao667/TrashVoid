const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { explainFile } = require('../electron/file-explainer')
const { createFileInspector } = require('../electron/file-inspector')

// Ground truth comes from file signatures, not from the classifier being measured.
async function signature(target, size) {
  const handle = await fs.open(target, 'r')
  try {
    const buffer = Buffer.alloc(128)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const header = buffer.subarray(0, bytesRead)
    const hex = header.toString('hex')
    const ascii = header.toString('latin1')
    if (hex.startsWith('89504e470d0a1a0a')) return { kind: 'media-file', evidence: 'PNG 文件签名', type: '图片' }
    if (hex.startsWith('ffd8ff')) return { kind: 'media-file', evidence: 'JPEG 文件签名', type: '图片' }
    if (/^GIF8[79]a/.test(ascii)) return { kind: 'media-file', evidence: 'GIF 文件签名', type: '图片' }
    if (ascii.startsWith('RIFF') && ['WEBP', 'WAVE'].includes(ascii.slice(8, 12))) return { kind: 'media-file', evidence: 'RIFF 容器及 WEBP/WAVE 标识', type: '图片或音频' }
    if (ascii.slice(4, 8) === 'ftyp' || ascii.startsWith('fLaC') || ascii.startsWith('ID3')) return { kind: 'media-file', evidence: '媒体容器/音频文件签名', type: '媒体文件' }
    if (ascii.startsWith('%PDF-')) return { kind: 'document', evidence: 'PDF 文件签名', type: 'PDF 文档' }
    if (ascii.startsWith('SQLite format 3\0')) return { kind: 'database', evidence: 'SQLite 文件签名', type: '数据库' }
    if (ascii.startsWith('BLENDER')) return { kind: 'design-project', evidence: 'Blender 工程文件签名', type: '三维工程' }
    if (ascii.startsWith('GGUF')) return { kind: 'ai-model', evidence: 'GGUF 模型文件签名', type: 'AI 模型' }
    if (hex.startsWith('377abcaf271c') || hex.startsWith('526172211a07') || hex.startsWith('1f8b')) return { kind: 'archive', evidence: '7z/RAR/GZIP 文件签名', type: '压缩归档' }
    if (hex.startsWith('504b0304') || hex.startsWith('504b0506')) {
      const tail = Buffer.alloc(Math.min(65557, size))
      await handle.read(tail, 0, tail.length, size - tail.length)
      const names = tail.toString('latin1')
      if (/word\/document\.xml|xl\/workbook\.xml|ppt\/presentation\.xml/.test(names)) return { kind: 'document', evidence: 'ZIP 容器与 Office 文档内部目录', type: 'Office 文档' }
      return { kind: 'archive', evidence: 'ZIP 文件签名', type: '压缩归档' }
    }
    if (ascii.startsWith('MZ') && bytesRead >= 64) {
      const offset = header.readUInt32LE(60)
      if (offset > 0 && offset < Math.min(size - 24, 1024 ** 2)) {
        const pe = Buffer.alloc(24)
        await handle.read(pe, 0, 24, offset)
        if (pe.toString('latin1', 0, 4) === 'PE\0\0') return { kind: pe.readUInt16LE(22) & 0x2000 ? 'program-resource' : 'executable', evidence: 'MZ、PE 文件头及组件标志', type: 'Windows 程序或组件' }
      }
    }
    if (hex.startsWith('4c0000000114020000000000c000000000000046')) return { kind: 'shortcut', evidence: 'Windows Shell Link 文件头', type: '快捷方式' }
    return null
  } finally { await handle.close() }
}

async function main() {
  const profile = os.homedir()
  const candidates = [path.join(profile, 'Downloads'), path.join(profile, 'Desktop'),
    'D:\\Download', path.join(profile, 'Documents'), 'D:\\miHoYo Launcher',
    path.join(profile, 'AppData/Local/Google/Chrome/User Data/Default/GPUCache')]
  const roots = []
  for (const root of candidates) { try { if ((await fs.lstat(root)).isDirectory()) roots.push(root) } catch {} }
  const queues = roots.map(root => [root])
  const counts = new Map()
  const selected = []
  const skip = new Set(['node_modules', '.git', '.codex', 'trashvoid-app', 'TrashVoid', 'Cache', 'GPUCache'])
  const started = Date.now()
  let visited = 0
  while (queues.some(queue => queue.length) && selected.length < 60 && visited < 20000 && Date.now() - started < 90000) {
    for (const queue of queues) {
      if (!queue.length || selected.length >= 60) continue
      const directory = queue.shift()
      let entries
      try { entries = await fs.readdir(directory, { withFileTypes: true }) } catch { continue }
      for (const entry of entries) {
        if (selected.length >= 60 || visited >= 20000) break
        if (entry.isSymbolicLink()) continue
        const target = path.join(directory, entry.name)
        if (entry.isDirectory()) { if (!skip.has(entry.name)) queue.push(target); continue }
        if (!entry.isFile()) continue
        visited++
        const extension = path.extname(entry.name).toLowerCase() || '(无扩展名)'
        if ((counts.get(extension) || 0) >= 3) continue
        counts.set(extension, (counts.get(extension) || 0) + 1)
        selected.push(target)
      }
    }
  }
  const inspector = createFileInspector()
  const rows = []
  for (const target of selected) {
    try {
      const stat = await fs.lstat(target)
      const expected = await signature(target, stat.size)
      const explanation = explainFile({ path: target, type: 'file' })
      const displayed = await inspector.inspect(target, 1)
      const verdict = !expected ? '待独立复核' : explanation.kind === expected.kind ? '基础类型正确' : explanation.kind === 'unknown' ? '未识别' : '需复核差异'
      rows.push({ path: target, bytes: stat.size, detectedKind: explanation.kind, displayedExplanation: displayed.what,
        expectedType: expected?.type || '', expectedKind: expected?.kind || '', evidence: expected?.evidence || '没有可独立验证的文件签名', verdict,
        softwareAttributionReview: '待人工确认', cleanupAdviceReview: '未纳入本次类型准确率' })
    } catch (error) { rows.push({ path: target, verdict: '无法读取', evidence: error.code || error.message }) }
  }
  const verified = rows.filter(row => row.expectedKind)
  const correct = verified.filter(row => row.verdict === '基础类型正确').length
  const unknown = verified.filter(row => row.verdict === '未识别').length
  const discrepancy = verified.length - correct - unknown
  const report = { createdAt: new Date().toISOString(), roots, visited, sampled: rows.length,
    method: '跨目录、按扩展名分层，每种最多3份。仅用文件签名核验基础类型；不将本地规则自身作为正确答案。只读取有限的文件头和容器目录字节，不执行文件、不解压文档内容、不发送到网络。',
    summary: { independentlyVerifiable: verified.length, correct, unrecognized: unknown, needsReview: discrepancy,
      verifiedTypePassRate: verified.length ? +(100 * correct / verified.length).toFixed(1) : null,
      awaitingIndependentReview: rows.length - verified.length },
    scope: '只代表这批样本的基础类型/用途一致率，不代表全部文件、软件归属或删除建议准确率。', rows }
  const output = path.resolve(__dirname, '../build/recognition-audit')
  await fs.mkdir(output, { recursive: true })
  await fs.writeFile(path.join(output, 'real-files.json'), JSON.stringify(report, null, 2))
  const columns = ['path', 'bytes', 'detectedKind', 'displayedExplanation', 'expectedType', 'evidence', 'verdict', 'softwareAttributionReview', 'cleanupAdviceReview']
  const cell = value => { const text = String(value); return '"' + (/^[=+\-@]/.test(text) ? "'" : '') + text.replaceAll('"', '""') + '"' }
  const csv = [columns, ...rows.map(row => columns.map(column => row[column] ?? ''))].map(row => row.map(cell).join(',')).join('\n')
  await fs.writeFile(path.join(output, '真实文件识别记录.csv'), '\uFEFF' + csv)
  console.log(JSON.stringify({ sampled: report.sampled, summary: report.summary, scope: report.scope, output }))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
