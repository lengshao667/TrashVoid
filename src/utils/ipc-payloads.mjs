// Pick primitives explicitly: Vue proxies cannot cross Electron's structured-clone boundary.
export function applicationReference(reference) {
  if (!reference || typeof reference.id !== 'string' || !reference.id || !['applications', 'search', 'advice'].includes(reference.source)) {
    throw new Error('应用信息已变化，请刷新列表后重试。')
  }
  const payload = { id: reference.id, source: reference.source }
  if (reference.source === 'advice') {
    if (typeof reference.token !== 'string' || !reference.token) throw new Error('清除建议已过期，请重新统计。')
    payload.token = reference.token
  }
  return payload
}
