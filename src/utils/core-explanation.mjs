// Keep a complete purpose sentence; never cut a safety condition halfway through.
export function corePurpose(value) {
  const text = String(value || '').trim().replace(/^\s*(?:用途|说明|解释)\s*[:：]\s*/, '')
  if (/^(?:官方资料|公开资料)[:：]/u.test(text)) {
    const sentences = text.match(/[^。！？\n]+[。！？]?/gu)?.map(sentence => sentence.trim()).filter(Boolean) || []
    const summary = sentences.slice(0, 2).join('')
    return summary.length <= 180 ? summary : ''
  }
  const sentence = text.match(/^[^。！？\n]+[。！？]?/)?.[0]?.trim() || ''
  return sentence.length <= 100 ? sentence : ''
}
export function coreAdvice(item = {}) {
  const protectedAdvice = {
    'cloud-data': '删除可能同步到云端，请用网盘自带的空间管理功能。',
    'system-data': '删除可能影响系统正常运行。',
    'security-data': '避免丢失密钥或重要凭据。',
    'account-data': '避免丢失账号资料或登录状态。',
    'chat-data': '避免丢失聊天记录或附件。',
    'game-save': '删除会丢失游戏进度。',
    'software-config': '删除可能重置设置或影响软件启动。',
    'software-plugin': '删除可能让插件或附加功能失效。',
    'development-dependency': '删除可能影响项目运行或丢失版本记录。',
    'database': '可能保存重要资料或软件状态。',
    'research-data': '避免丢失数据集、实验记录或分析结果。',
    'medical-data': '可能包含医学影像或个人生物信息，请妥善保管。',
    'program-resource': '删除可能导致软件缺少功能或无法运行。',
    'executable': '需要移除软件时，请使用卸载功能。',
    'backup-file': '确认原资料完整且不再需要备份后再处理。',
    'partial-download': '确认下载任务已结束且不再需要后再处理。',
    'installer': '不再需要安装时再处理，需要时可能要重新下载。'
  }
  if (protectedAdvice[item.roleKind]) return protectedAdvice[item.roleKind]
  if (item.kind === 'folder') return '不要整夹删除，先挑选不需要的文件。'
  if (!item.canDelete) return item.roleKind === 'unknown' ? '用途尚未确定，不要直接删除。' : '先通过所属软件查看和管理。'
  return '确认不再需要后，可移入回收站。'
}
