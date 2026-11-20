// Plain-language reason for one rule group, shown right under that group while choosing.
// The scan details keep the exact wording; this is the version people read while deciding.
export function cleanupGroupReason(row = {}) {
  const count = value => Number.isSafeInteger(value) && value > 0 ? value : 0
  const reasons = []
  if (row.softwareRunning) reasons.push('软件还开着，先关掉它才能清')
  if (row.servicesRunning) reasons.push('Windows 更新服务还没停')
  if (['unknown', 'out-of-range'].includes(row.ruleCompatibilityStatus)) reasons.push('这个版本还没核对过，不按低风险自动清')
  if (count(row.tooNewFiles)) reasons.push(`${count(row.tooNewFiles)} 个文件刚生成不久，还没过保留期`)
  const kept = count(row.preservedFiles) - count(row.ignoredFiles)
  if (kept > 0) reasons.push(`${kept} 个文件要留着，或还没确认能不能删`)
  if (count(row.ignoredFiles)) reasons.push(`${count(row.ignoredFiles)} 个文件在忽略清单里`)
  if (count(row.excludedByPattern)) reasons.push(`${count(row.excludedByPattern)} 个文件不符合这次的规则`)
  if (count(row.unreadableCount)) reasons.push(`${count(row.unreadableCount)} 个位置读不到`)
  return reasons.join('；')
}

// What deleting this group would actually cost, straight from the rule that
// matched it. Kept next to the reason so people see the consequence while
// choosing, not only after opening the file explanation.
export function cleanupGroupImpact(row = {}) {
  return String(row.ruleResult || '').trim()
}

export function cleanupScanNotes(rows = []) {
  const count = key => rows.reduce((sum, row) => sum + (Number.isSafeInteger(row[key]) && row[key] > 0 ? row[key] : 0), 0)
  const notes = []
  if (count('preservedFiles')) notes.push(`${count('preservedFiles')} 个文件已忽略或用途需要保留，本次不清理`)
  if (count('tooNewFiles')) notes.push(`${count('tooNewFiles')} 个文件还没达到保留期限，本次保留`)
  if (count('excludedByPattern')) notes.push(`${count('excludedByPattern')} 个文件不符合这次规则的文件名范围，不在本次清理范围`)
  if (count('unreadableCount')) notes.push(`${count('unreadableCount')} 个位置无法读取，其他可读位置已继续检查`)
  const matchingRules = rows.filter(row => row.matchedFiles > 0)
  if (matchingRules.some(row => row.softwareRunning)) notes.push('部分缓存所属软件仍在运行，关闭后才能清理')
  if (matchingRules.some(row => row.servicesRunning)) notes.push('Windows 更新相关服务仍在运行或状态未确认，对应内容暂不清理')
  if (matchingRules.some(row => ['unknown', 'out-of-range'].includes(row.ruleCompatibilityStatus))) notes.push('部分软件版本没有通过当前规则的核对，对应内容不作为低风险自动清理')
  return notes
}

export function cleanupScanReport({ rows = [], truncations = [], readStatus = null, partial = false, candidateCount = null, selectedCount = null, ruleAudit = null } = {}) {
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0
  const sections = [
    { key: 'candidates', title: '可清理候选', items: [] },
    { key: 'preserved', title: '已保留或暂不能清理', items: [] },
    { key: 'outside', title: '未纳入本次清单', items: [] },
    { key: 'unreadable', title: '未读取的位置', items: [] }
  ]
  if (Number.isSafeInteger(candidateCount) && candidateCount >= 0) {
    sections[0].items.push(candidateCount ? `有 ${candidateCount} 个通过规则和用途检查的候选${Number.isSafeInteger(selectedCount) && selectedCount >= 0 && selectedCount <= candidateCount ? `，当前选择 ${selectedCount} 个` : ''}。清理前还会复核文件和占用状态。` : '本次没有通过规则和用途检查的候选，不代表磁盘没有其他文件。')
  }
  for (const row of rows) {
    const label = row.ruleLabel || row.ruleId || '本次规则', retained = []
    const ignored = [count(row.ignoredFiles) ? `${row.ignoredFiles} 个文件` : '', count(row.ignoredLocations) ? `${row.ignoredLocations} 个位置` : ''].filter(Boolean)
    if (ignored.length) retained.push('已忽略 ' + ignored.join('、'))
    if (count(row.preservedFiles) > count(row.ignoredFiles)) retained.push(`${count(row.preservedFiles) - count(row.ignoredFiles)} 个用途需要保留或仍未确认`)
    if (count(row.tooNewFiles)) retained.push(`${count(row.tooNewFiles)} 个还在保留期内`)
    if (row.matchedFiles > 0 || row.eligibleFiles > 0) {
      if (row.softwareRunning) retained.push('相关软件仍在运行，或未能确认已经关闭')
      if (row.servicesRunning) retained.push('相关服务尚未确认已停止')
      if (['unknown', 'out-of-range'].includes(row.ruleCompatibilityStatus)) retained.push('版本未通过核对，不自动按低风险清理')
    }
    if (retained.length) sections[1].items.push(`${label}：${retained.join('，')}。`)
    if (count(row.excludedByPattern)) sections[2].items.push(`${label}：${count(row.excludedByPattern)} 个文件的名称或目录结构不符合规则。`)
    if (count(row.unreadableCount)) sections[3].items.push(`${label}：${count(row.unreadableCount)} 个位置无法读取。`)
  }
  for (const item of truncations) {
    const label = item.ruleLabel || item.ruleId || '本次规则'
    if (item.reason === 'unreadable') {
      const note = `${label}：${count(item.unreadableCount) || 1} 个位置无法读取。`
      if (!sections[3].items.includes(note)) sections[3].items.push(note)
    } else sections[2].items.push(item.reason === 'result-limit'
      ? `${label}：有 ${count(item.omitted)} 个匹配项未列出，不会在本次清理。`
      : `${label}：这条检查未完成，未列出的文件不会在本次清理。`)
  }
  const knownReadCount = Number.isSafeInteger(readStatus?.unreadable) && readStatus.unreadable >= 0
  if (knownReadCount && readStatus.unreadable > 0) sections[3].items.unshift(`整个扫描范围有 ${readStatus.unreadable} 个位置未读取${count(readStatus.permissions) && count(readStatus.permissions) <= readStatus.unreadable ? `，其中 ${readStatus.permissions} 个是权限受限` : ''}。不是空目录，未读取的内容不参与本次清理。`)
  else if (partial && !sections[3].items.length) sections[3].items.push('本次仍有未完成的读取，未列出的内容不参与清理。')
  if (ruleAudit?.duplicateTargetCount) sections[2].items.push('重复规则已合并，同一目标不会重复清理。')
  return { hasUnreadable: sections[3].items.length > 0, sections: sections.filter(section => section.items.length) }
}
