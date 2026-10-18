import { h } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { actionError, trashConfirmation } from './file-action-copy.mjs'

export async function locatePath(path, onError) {
  try {
    const api = window.trashVoidAPI
    if (!path || !api?.showItemInFolder) throw Error('当前位置无法打开，请在桌面版重新查看文件。')
    if (await api.showItemInFolder(path) === false) throw Error('无法打开位置，请检查文件是否已移动或当前账户是否有权限。')
    return true
  } catch (error) {
    const message = actionError(error, '无法打开位置，请检查文件是否已移动或当前账户是否有权限。')
    if (onError) onError(message)
    else ElMessage.error(message)
    return false
  }
}
export async function openSystemRecycleBin() {
  try {
    const api = window.trashVoidAPI
    if (!api?.openRecycleBin || await api.openRecycleBin() === false) throw Error('无法打开系统回收站，请稍后重试。')
    return true
  } catch (error) { ElMessage.error(actionError(error, '无法打开系统回收站，请稍后重试。')); return false }
}
export async function confirmFileTrash(item, notice = '') {
  const copy = trashConfirmation(item, notice)
  if (!copy.path) { ElMessage.warning('文件位置不完整，请重新识别后再删除。'); return false }
  const paragraph = (label, value) => h('p', { style: { margin: '8px 0', overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' } }, [h('b', label), value])
  try {
    await ElMessageBox.confirm(h('div', { class: 'file-trash-confirmation', style: { maxHeight: '45vh', overflowY: 'auto' } }, [
      paragraph('目标：', copy.name), paragraph('位置：', copy.path), paragraph('影响：', copy.impact),
      paragraph('', copy.notice)
    ]), '确认删除文件', { type: 'warning', confirmButtonText: '移入回收站', cancelButtonText: '取消', closeOnClickModal: false })
    return true
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(actionError(error, '确认窗口未能打开，请重试。'))
    return false
  }
}
export function notifyTrashed({ count = 1, failed = 0, openRecovery } = {}) {
  if (!count) { ElMessage.warning('没有文件移入回收站，原文件已保留。'); return }
  const text = (count === 1 ? '已移入回收站。' : '已移入回收站 ' + count + ' 个文件。') + (failed ? '另有 ' + failed + ' 项未处理，原文件已保留。' : '')
  const link = (label, callback) => h('button', { type: 'button', class: 'file-feedback-link', onClick: callback }, label)
  ElMessage({ type: failed ? 'warning' : 'success', duration: 6000, message: h('span', { class: 'file-action-feedback' }, [
    text, link('查看回收站', openSystemRecycleBin), ...(openRecovery ? [link('恢复记录', openRecovery)] : [])
  ]) })
}
