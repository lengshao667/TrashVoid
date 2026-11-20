// 清理不会请求更高的系统权限。当前账户处理不了的项目会被跳过并保留原文件，
// 这里只负责把跳过的原因说清楚。
export function skippedCleanupMessage(skipped) {
  const rows = Array.isArray(skipped) ? skipped.filter(row => row && row.path) : []
  if (!rows.length) return ''
  const shown = rows.slice(0, 3).map(row => row.path).join('、')
  const more = rows.length > 3 ? ' 等' : ''
  return `已跳过 ${rows.length} 项：${shown}${more}；这些项目当前账户没有足够权限，原文件已保留。`
}
