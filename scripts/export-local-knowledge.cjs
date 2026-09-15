const fs = require('node:fs/promises')
const path = require('node:path')
const { domains, compoundFormats } = require('../electron/domain-knowledge')
const { formats, software } = require('../electron/file-knowledge')
const { termGroups, termMeanings, folderEntries } = require('../electron/local-terms')
async function main() {
  const file = path.resolve(__dirname, '../docs/本地识别与翻译覆盖.md')
  const extensions = new Set(formats.flatMap(row => row[2].split(' ')))
  const lines = ['# 本地识别与翻译覆盖', '',
    `当前覆盖 ${domains.length} 个扩充领域；总计 ${extensions.size} 种扩展名、${compoundFormats.length} 种复合后缀、${termMeanings.size} 个英文术语、${folderEntries.length} 组专业目录名称和 ${software.length} 条软件路径别名。`, '',
    '不开启 AI 也能使用。说明按常见格式和软件上下文生成，不代表逐字节验证了内容；多用途后缀保留歧义，词义不会赋予清理权限。新增资料识别默认保留，原有声明式清理规则不扩展。', '',
    '新增知识主要位于 electron/domain-knowledge.js 和 electron/local-terms.js。修改后运行 node scripts/export-local-knowledge.cjs 更新本表。', '',
    '## 格式扩充', '']
  for (const domain of domains) {
    lines.push(`### ${domain.name}`, '', '| 后缀 | 本地说明 |', '| --- | --- |')
    for (const [, what, suffixes] of domain.formats) lines.push(`| ${suffixes} | ${what} |`)
    lines.push('')
  }
  lines.push('## 英文术语翻译', '')
  for (const [name, terms] of termGroups) {
    lines.push(`### ${name}`, '', '| 英文及常见变体 | 中文 |', '| --- | --- |')
    for (const [en, zh] of terms) lines.push(`| ${en} | ${zh} |`)
    lines.push('')
  }
  lines.push('## 专业目录', '', '| 常用名称 | 说明 |', '| --- | --- |')
  for (const [names, , what] of folderEntries) lines.push(`| ${names.replaceAll('|', ' / ')} | ${what} |`)
  lines.push('', '## 多用途格式与边界', '',
    '- MAT：MATLAB 目录解释为计算数据；Unity 目录解释为材质；其他位置保留多用途说明。',
    '- SAV：SPSS 目录解释为统计数据，游戏存档目录仍按存档保护。',
    '- TS：蓝光 BDMV/STREAM 下是音视频传输流；普通开发目录保持 TypeScript 源码说明。',
    '- ABC、PDB、GPX、NC、GBR、SHX 等根据已识别软件或明确目录特征区分。',
    '- .nii.gz、.fastq.gz 和 .fasta.gz 识别为压缩的医学或生物数据，不只解释为压缩包。',
    '- 聊天、账户、系统、密钥、云同步和存档保护优先；未知名字中的短人名及数字串不会被当作公开术语上传。', '',
    '## 部分核对资料', '',
    '- [Unreal 项目、资源与关卡](https://dev.epicgames.com/documentation/unreal-engine/unreal-projects-and-gameplay?application_version=4.27)',
    '- [Godot TSCN/TRES 格式](https://docs.godotengine.org/en/4.7/engine_details/file_formats/tscn.html)',
    '- [Adobe AAF 媒体交换](https://helpx.adobe.com/premiere/desktop/render-and-export/export-files/export-aaf-files.html)',
    '- [Adobe EDL 剪辑列表](https://helpx.adobe.com/premiere/desktop/render-and-export/export-files/export-a-project-as-an-edl-file.html)',
    '- [NumPy NPY/NPZ 数据](https://numpy.org/doc/2.0/reference/generated/numpy.lib.format.html)',
    '- [MATLAB MAT 格式](https://www.mathworks.com/help/matlab/import_export/mat-file-versions.html)', '',
    '术语和用途说明由本项目整理编写；“覆盖”表示存在本地规则，并非已对每类真实文件做全面兼容性认证。', '')
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, lines.join('\n'))
  console.log(file)
}
main().catch(error => { console.error(error); process.exitCode = 1 })
