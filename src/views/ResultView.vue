<script setup>
import { computed, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import TrashVoidMascot from '../components/TrashVoidMascot.vue'

const props = defineProps({
  freedBytes: { type: Number, default: 0 },
  count: { type: Number, default: 0 },
  failed: { type: Number, default: 0 },
  results: { type: Array, default: () => [] },
  restoreToken: { type: String, default: null },
  restoreCount: { type: Number, default: 0 }
})

const emit = defineEmits(['again', 'advanced', 'home', 'restore-finished'])
const restoring = ref(false)
const restoredCount = ref(0)

const freedSize = computed(() => {
  const bytes = Math.max(0, Number(props.freedBytes) || 0)
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
})

const statusLabels = {
  trashed: '已放入回收站',
  partial: '部分完成',
  'software-running': '已安全跳过',
  'service-running': '系统更新中，已跳过',
  blocked: '已安全拦截',
  'needs-review': '需要确认',
  'unsafe-path': '路径已安全拦截',
  'too-new': '暂时保留',
  unreadable: '无法读取',
  error: '处理失败'
}

function formatBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0)
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${value} B`
}

function resultMessage(item) {
  if (item.status === 'trashed') return `已移动 ${item.count || 0} 项，共 ${formatBytes(item.bytes)}。可打开系统回收站查看；若项目仍存在，可由 Windows 恢复。`
  if (item.status === 'partial') return `已移动 ${item.count || 0} 项，另有 ${item.failed || 0} 项正在使用或权限不足。`
  if (item.status === 'software-running') return '相关软件仍在运行，为避免损坏缓存或会话，本次没有清理。'
  if (item.status === 'service-running') return 'Windows 更新或模块安装服务正在运行，或暂时无法确认服务状态；本次没有清理。'
  if (item.status === 'blocked') return '这项内容没有通过本次安全确认，因此没有清理。'
  if (item.status === 'needs-review') return item.reason || '本地检查发现它可能不是普通缓存，本次没有清理。'
  if (item.status === 'unsafe-path') return '文件已经不在原规则范围内，或路径包含链接；为避免误删，本次没有清理。'
  if (item.status === 'too-new') return '这个文件还没有达到规则设定的保留期，本次没有清理。'
  if (item.status === 'unreadable') return '文件可能已被移动、正在使用，或当前账户没有读取权限。'
  return '处理过程中出现问题，这项内容没有被移动。'
}

function openItemLocation(item) {
  if (item.path && window.trashVoidAPI?.showItemInFolder) {
    window.trashVoidAPI.showItemInFolder(item.path)
  }
}

async function openRecycleBin() {
  if (window.trashVoidAPI?.openRecycleBin) {
    try {
      const opened = await window.trashVoidAPI.openRecycleBin()
      if (!opened) ElMessage.error('无法打开系统回收站，请稍后重试。')
    } catch {
      ElMessage.error('无法打开系统回收站，请稍后重试。')
    }
  } else {
    ElMessage.info('桌面版会直接打开系统回收站，浏览器预览中请手动打开。')
  }
}

async function restoreLastCleanup() {
  if (restoring.value || !props.restoreToken || !window.trashVoidAPI?.restoreLastCleanup) return
  try {
    await ElMessageBox.confirm(
      `将尝试把本次清理中已匹配的 ${props.restoreCount} 项还原到原位置。原位置已有同名内容时会安全跳过，不会覆盖。`,
      '还原本次清理',
      { type: 'warning', confirmButtonText: '还原到原位置', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  restoring.value = true
  try {
    const result = await window.trashVoidAPI.restoreLastCleanup(props.restoreToken)
    if (result.status === 'expired') {
      ElMessage.warning('本次还原记录已过期，请打开系统回收站查看。')
      emit('restore-finished')
      return
    }
    restoredCount.value += Number(result.count) || 0
    if (result.failed) ElMessage.warning(`已还原 ${result.count} 项，另有 ${result.failed} 项因位置冲突、已被移动或状态变化而跳过。`)
    else ElMessage.success(`已还原 ${result.count} 项到原位置。`)
    if (!result.remaining) emit('restore-finished')
  } catch {
    ElMessage.error('还原没有完成，请打开系统回收站手动查看。')
  } finally {
    restoring.value = false
  }
}
</script>

<template>
  <main class="page result-page">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">TV</span> TrashVoid</div>
      <el-button text @click="$emit('home')">回到首页</el-button>
    </header>

    <section class="result-body">
      <TrashVoidMascot :size="results.length ? 180 : 250" :state="count ? 'success' : 'protected'" />
      <h1 v-if="count">本次已放入回收站 {{ freedSize }}</h1>
      <h1 v-else>这次没有移动任何文件</h1>
      <p v-if="count" class="muted">{{ count }} 个项目已成功放入回收站，可打开系统回收站查看。</p>
      <p v-if="restoreToken && restoreCount && !restoredCount" class="restore-note">其中 {{ restoreCount }} 项已建立本次还原记录，30 分钟内可以尝试还原到原位置。</p>
      <p v-else-if="restoredCount" class="restore-note is-restored">已还原 {{ restoredCount }} 项到原位置。</p>
      <p v-else class="muted">TrashVoid 保留了无法安全处理的内容，请查看下面的具体原因。</p>
      <p v-if="failed" class="result-warning">另有 {{ failed }} 个文件或项目被跳过，电脑里的原文件仍然保留。</p>

      <section v-if="results.length" class="result-details" aria-label="逐项清理结果">
        <div v-for="item in results" :key="item.id" class="result-item" :class="`status-${item.status}`">
          <div class="result-item-head">
            <strong>{{ item.name }}</strong>
            <span class="result-status">{{ statusLabels[item.status] || '未处理' }}</span>
          </div>
          <p>{{ resultMessage(item) }}</p>
          <div class="result-path-row">
            <span :title="item.path">{{ item.path }}</span>
            <el-button v-if="item.path" text size="small" @click="openItemLocation(item)">查看原位置</el-button>
          </div>
        </div>
      </section>
      <div class="result-actions">
        <el-button v-if="restoreToken && restoreCount" type="primary" size="large" :loading="restoring" @click="restoreLastCleanup">还原本次清理</el-button>
        <el-button size="large" @click="openRecycleBin">打开回收站</el-button>
        <el-button type="primary" size="large" @click="$emit('again')">再扫一轮</el-button>
        <el-button size="large" class="advanced-entry" @click="$emit('advanced')">查看空间分析</el-button>
      </div>
    </section>
  </main>
</template>

<style scoped>
.result-body {
  position: relative;
  z-index: 1;
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
}

.result-body h1 {
  margin: 26px 0 8px;
  font-size: 38px;
  color: var(--green-soft);
}

.result-body p {
  margin: 0 0 26px;
}

.result-warning {
  color: #f5c46b;
}

.restore-note {
  margin: 10px 0 0;
  color: #9a6614;
  font-size: 13px;
}

.restore-note.is-restored {
  color: #168166;
}

.result-details {
  width: min(760px, 100%);
  max-height: 300px;
  margin: 0 0 22px;
  overflow: auto;
  text-align: left;
}

.result-item {
  padding: 13px 15px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #ffffff;
}

.result-item + .result-item {
  margin-top: 9px;
}

.result-item.status-trashed {
  border-color: rgba(69, 240, 168, 0.35);
}

.result-item.status-partial,
.result-item.status-software-running,
.result-item.status-service-running,
.result-item.status-blocked,
.result-item.status-needs-review,
.result-item.status-unsafe-path,
.result-item.status-too-new,
.result-item.status-unreadable,
.result-item.status-error {
  border-color: rgba(255, 194, 75, 0.38);
}

.result-item-head,
.result-path-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}

.result-item-head strong {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.result-status {
  flex-shrink: 0;
  color: var(--green-soft);
  font-size: 12px;
}

.result-item:not(.status-trashed) .result-status {
  color: var(--amber);
}

.result-item p {
  margin: 7px 0;
  color: var(--muted);
  font-size: 13px;
}

.result-path-row span {
  min-width: 0;
  overflow: hidden;
  color: var(--muted);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.result-actions {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  justify-content: center;
}
</style>
