<script setup>
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
defineProps({ disabled: Boolean })
const opening = ref(false)
async function openSettings() {
  if (opening.value) return
  if (!window.trashVoidAPI?.openWindowsStorageSettings) return ElMessage.info('请在 Windows 设置中打开“系统 → 存储 → 临时文件”。')
  opening.value = true
  try {
    const result = await window.trashVoidAPI.openWindowsStorageSettings()
    if (!result?.opened) ElMessage.error('未能打开，请手动进入“设置 → 系统 → 存储”。')
  } catch { ElMessage.error('未能打开，请手动进入“设置 → 系统 → 存储”。') }
  finally { opening.value = false }
}
</script>

<template>
  <details class="system-cleanup-entry">
    <summary>还想省空间？检查 Windows 旧更新和旧系统</summary>
    <p>Windows 的“临时文件”中还可能有旧更新、更新下载的共享缓存和以前的系统。这些由 Windows 判断能否清理，TV 不直接删除。</p>
    <p>打开后查看系统盘的“临时文件”，只选确认不再需要的项目。删除以前的 Windows 后，就不能通过它退回旧版本。不要误选仍需保留的“下载”和回收站内容。</p>
    <div class="system-cleanup-actions">
      <el-button size="small" :disabled="disabled" :loading="opening" @click="openSettings">打开 Windows 存储设置</el-button>
      <a href="https://support.microsoft.com/en-us/windows/deployment/install-upgrade/delete-your-previous-version-of-windows" target="_blank" rel="noopener noreferrer">微软说明</a>
    </div>
  </details>
</template>

<style scoped>
.system-cleanup-entry{margin:12px 0;padding:10px 0;border-block:1px solid var(--line);font-size:13px;line-height:1.7;overflow-wrap:anywhere}.system-cleanup-entry summary{cursor:pointer;color:var(--text);font-weight:600}.system-cleanup-entry p{margin:8px 0;color:var(--muted);font-size:12px}.system-cleanup-actions{display:flex;align-items:center;flex-wrap:wrap;gap:12px}.system-cleanup-actions a{font-size:12px;color:var(--accent)}
</style>
