export function cleanupScanNotes(rows = []) {
  const count = key => rows.reduce((sum, row) => sum + (Number.isSafeInteger(row[key]) && row[key] > 0 ? row[key] : 0), 0)
  const notes = []
  if (count('preservedFiles')) notes.push(`${count('preservedFiles')} 个文件已忽略或用途需要保留，未列入清理清单`)
  if (count('tooNewFiles')) notes.push(`${count('tooNewFiles')} 个文件还没达到保留期限，本次保留`)
  if (count('excludedByPattern')) notes.push(`${count('excludedByPattern')} 个文件不符合这次规则的文件名范围，未列入清单`)
  if (count('unreadableCount')) notes.push(`${count('unreadableCount')} 个位置无法读取，其他可读位置已继续检查`)
  const matchingRules = rows.filter(row => row.matchedFiles > 0)
  if (matchingRules.some(row => row.softwareRunning)) notes.push('部分缓存所属软件仍在运行，关闭后才能清理')
  if (matchingRules.some(row => row.servicesRunning)) notes.push('Windows 更新相关服务仍在运行或状态未确认，对应内容暂不清理')
  if (matchingRules.some(row => ['unknown', 'out-of-range'].includes(row.ruleCompatibilityStatus))) notes.push('部分软件版本没有通过当前规则的核对，对应内容不作为低风险自动清理')
  return notes
}
