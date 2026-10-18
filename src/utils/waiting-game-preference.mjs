import { readonly, ref } from 'vue'

export const WAITING_GAME_STORAGE_KEY = 'trashvoid-waiting-game-enabled-v1'
function savedPreference() {
  try { return window.localStorage.getItem(WAITING_GAME_STORAGE_KEY) !== 'false' }
  catch { return true }
}
const enabled = ref(savedPreference())
export const waitingGameEnabled = readonly(enabled)

export function setWaitingGameEnabled(value) {
  if (typeof value !== 'boolean') throw new Error('请选择开启或关闭小游戏。')
  try { window.localStorage.setItem(WAITING_GAME_STORAGE_KEY, String(value)) }
  catch { throw new Error('小游戏设置未保存，请重试。') }
  enabled.value = value
}
