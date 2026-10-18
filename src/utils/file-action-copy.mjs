import { coreAdvice } from './core-explanation.mjs'

export const FILE_TRASH_LABEL = '删除（移入回收站）'
export function trashConfirmation(item = {}, notice = '') {
  const path = String(item.path || item.target || '').trim()
  return {
    name: String(item.name || path.split(/[\\/]/u).at(-1) || '所选文件'),
    path,
    impact: String(item.impact || item.reason || coreAdvice(item)),
    notice: notice || '文件会移入系统回收站；清空回收站后无法从这里找回。'
  }
}
export function actionError(error, fallback) {
  const message = String(error?.message || fallback).replace(/^Error invoking remote method '[^']+': (?:Error: )?/u, '')
  if (/ENOENT|ENOTDIR/u.test(message)) return '文件已移动、被删除或位置发生变化，请刷新列表后再试。'
  if (/EACCES|EPERM|Access denied/iu.test(message)) return '当前账户没有足够权限，请检查文件权限后再试。'
  if (/not a function|Cannot read properties/iu.test(message)) return fallback
  return message
}
