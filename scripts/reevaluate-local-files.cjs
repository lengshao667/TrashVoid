const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const assert = require('node:assert/strict')
const { createFileInspector } = require('../electron/file-inspector')
const { explainFile } = require('../electron/file-explainer')
const { csvCell } = require('../electron/explanation-feedback')
async function main() {
  const baselinePath = path.resolve(__dirname, '../build/recognition-audit/real-files.json')
  const raw = await fs.readFile(baselinePath)
  const baselineHash = createHash('sha256').update(raw).digest('hex')
  const baseline = JSON.parse(raw)
  const inspector = createFileInspector()
  const rows = []
  for (const before of baseline.rows) {
    try {
      const stat = await fs.lstat(before.path)
      if (stat.size !== before.bytes || stat.mtimeMs > Date.parse(baseline.createdAt)) {
        rows.push({ path: before.path, status: '样本已变化，不参与对比', expectedKind: before.expectedKind }); continue
      }
      const item = await inspector.inspect(before.path, 'audit')
      const current = explainFile({ path: before.path, type: 'file' })
      rows.push({ path: before.path, status: '完成', bytes: stat.size,
        expectedKind: before.expectedKind, expectedEvidence: before.evidence,
        beforeRole: before.detectedKind, afterRole: current.kind,
        displayedRole: item.roleKind, actualFormat: item.formatKind, formatLabel: item.formatLabel,
        roleMatches: before.expectedKind ? current.kind === before.expectedKind : null,
        formatMatches: before.expectedKind ? item.formatKind === before.expectedKind : null,
        beforeExplanation: before.displayedExplanation, afterExplanation: item.what,
        impact: item.impact, canDelete: item.canDelete })
    } catch (error) { rows.push({ path: before.path, status: '无法复测', error: error.message, expectedKind: before.expectedKind }) }
  }
  const eligible = rows.filter(row => row.status === '完成' && row.expectedKind)
  const summary = { sampled: baseline.rows.length, completed: rows.filter(r => r.status === '完成').length,
    originalSignatureSamples: baseline.summary.independentlyVerifiable, comparableSignatureSamples: eligible.length,
    beforeRoleMatches: eligible.filter(r => r.beforeRole === r.expectedKind).length,
    afterRoleMatches: eligible.filter(r => r.roleMatches).length,
    afterFormatMatches: eligible.filter(r => r.formatMatches).length,
    roleFormatDifferences: eligible.filter(r => !r.roleMatches).length,
    withoutIndependentSignature: rows.filter(r => r.status === '完成' && !r.expectedKind).length,
    changedOrUnreadable: rows.filter(r => r.status !== '完成').length }
  const notes = [
    '固定复用原60个路径及此前记录的独立签名标签，没有重新抽样，也没有用新识别器给自己标答案。',
    '原用途类别与基础格式标签的比较，和新增的文件头格式比较，是两个不同指标，不能直接把新增格式符合率当成整体识别准确率。',
    '安装程序可以同时是PE程序，未完成下载/临时文件可以同时是ZIP；这些双重身份单独列出，不算已证实的用途错误。',
    '原样本未保存逐文件哈希；本次排除大小变化或修改时间晚于基线的文件，但不能证明内容逐字节完全相同。',
    '软件归属、实际用途、清理影响仍需人工核对；未删除文件、未运行待测文件、未请求外部AI。'
  ]
  const output = path.resolve(__dirname, '../build/recognition-audit-after')
  await fs.mkdir(output, { recursive: true })
  await fs.writeFile(path.join(output, 'same-files.json'), JSON.stringify({ createdAt: new Date().toISOString(), baselineHash, summary, notes, rows }, null, 2))
  const columns = ['path', 'status', 'expectedKind', 'beforeRole', 'afterRole', 'actualFormat', 'formatLabel', 'roleMatches', 'formatMatches', 'beforeExplanation', 'afterExplanation', 'impact', 'canDelete']
  await fs.writeFile(path.join(output, '同批文件前后对比.csv'), '\uFEFF' + [columns, ...rows.map(r => columns.map(c => r[c] ?? ''))].map(row => row.map(csvCell).join(',')).join('\r\n'))
  await fs.writeFile(path.join(output, '复测说明.md'), `# 同批60个文件复测\n\n- 已完成：${summary.completed}/${summary.sampled}。\n- 可比较的原签名样本：${eligible.length}。\n- 原有用途类别对基础格式标签：${summary.beforeRoleMatches}/${eligible.length} → ${summary.afterRoleMatches}/${eligible.length}。\n- 新增文件头格式与原独立签名标签一致：${summary.afterFormatMatches}/${eligible.length}。\n- 用途/状态与格式不同：${summary.roleFormatDifferences}；无独立签名依据：${summary.withoutIndependentSignature}。\n\n${notes.map(n => '- ' + n).join('\n')}\n`)
  assert.equal(createHash('sha256').update(await fs.readFile(baselinePath)).digest('hex'), baselineHash)
  console.log(JSON.stringify({ summary, output }))
}
main().catch(error => { console.error(error); process.exitCode = 1 })
