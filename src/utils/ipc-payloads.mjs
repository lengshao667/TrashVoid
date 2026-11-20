// Pick primitives explicitly: Vue proxies cannot cross Electron's structured-clone boundary.
export function applicationReference(reference) {
  if (!reference || typeof reference.id !== 'string' || !reference.id || !['applications', 'search'].includes(reference.source)) {
    throw new Error('应用信息已变化，请刷新列表后重试。')
  }
  return { id: reference.id, source: reference.source }
}
