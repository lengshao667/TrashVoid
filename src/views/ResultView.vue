<script setup>
import { locatePath } from '../utils/file-actions.mjs'
import { computed, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import FileActionMenu from '../components/FileActionMenu.vue'
import DiskSpaceChange from '../components/DiskSpaceChange.vue'

const props = defineProps({
  freedBytes: { type: Number, default: 0 },
  diskSpaceChange: { type: Object, default: null },
  count: { type: Number, default: 0 },
  failed: { type: Number, default: 0 },
  results: { type: Array, default: () => [] },
  resultsToken: { type: String, default: null },
  resultTotal: { type: Number, default: 0 },
  warning: { type: String, default: '' },
  restoreToken: { type: String, default: null },
  restoreCount: { type: Number, default: 0 }
})

const emit = defineEmits(['again', 'advanced', 'home', 'restore-finished', 'recycle'])
const restoring = ref(false)
const restoredCount = ref(0)
const resultPage = ref(1)
const RESULT_PAGE_SIZE = 50
const loadedResults = ref(null), resultPageLoading = ref(false)
const visibleResults = computed(() => props.resultsToken ? loadedResults.value || props.results : props.results.slice((resultPage.value - 1) * RESULT_PAGE_SIZE, resultPage.value * RESULT_PAGE_SIZE))
async function changeResultPage(value) {
  resultPage.value = value
  if (!props.resultsToken || !window.trashVoidAPI?.cleanupResultsPage) return
  resultPageLoading.value = true
  try { loadedResults.value = (await window.trashVoidAPI.cleanupResultsPage(props.resultsToken, (value - 1) * RESULT_PAGE_SIZE)).items }
  catch (error) { ElMessage.error(error.message || '这页处理结果未能读取。') }
  finally { resultPageLoading.value = false }
}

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
  if (item.status === 'trashed') return `${item.count || 0} 项 · ${formatBytes(item.bytes)}`
  if (item.status === 'partial') return `已移动 ${item.count || 0} 项，另有 ${item.failed || 0} 项未处理。${item.reason || ''}`
  if (item.status === 'software-running') return '相关软件仍在运行，为避免损坏缓存或会话，本次没有清理。'
  if (item.status === 'service-running') return 'Windows 更新或模块安装服务正在运行，或暂时无法确认服务状态；本次没有清理。'
  if (item.status === 'blocked') return '这项内容没有通过本次安全确认，因此没有清理。'
  if (item.status === 'needs-review') return item.reason || '本地检查发现它可能不是普通缓存，本次没有清理。'
  if (item.status === 'unsafe-path') return item.reason || '文件已经不在原规则范围内，或路径包含链接；为避免误删，本次没有清理。'
  if (item.status === 'too-new') return '这个文件还没有达到规则设定的保留期，本次没有清理。'
  if (item.status === 'unreadable') return item.reason || '文件可能已被移动、正在使用，或当前账户没有读取权限。'
  return '处理过程中出现问题，这项内容没有被移动。'
}

function openItemLocation(item) { return locatePath(item.path) }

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
  <main class="workspace-page result-page">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">TV</span> TrashVoid</div>
      <el-button text @click="$emit('home')">回到首页</el-button>
    </header>

    <section class="result-body">
      <h1 v-if="count">本次已放入回收站 {{ freedSize }}</h1>
      <h1 v-else>这次没有移动任何文件</h1>
      <p v-if="count" class="muted">{{ count }} 个项目，可到系统回收站查看；项目仍在时可由 Windows 恢复。</p>
      <p v-if="count" class="muted">这不是已释放的磁盘空间。确认不再需要后，可到“回收站”查看保留期限和可释放容量。</p>
      <DiskSpaceChange :value="diskSpaceChange" />
      <p v-if="restoreToken && restoreCount && !restoredCount" class="restore-note">其中 {{ restoreCount }} 项已建立本次还原记录，30 分钟内可以尝试还原到原位置。</p>
      <p v-else-if="restoredCount" class="restore-note is-restored">已还原 {{ restoredCount }} 项到原位置。</p>
      <p v-else-if="!count && !failed" class="muted">TrashVoid 保留了无法安全处理的内容，请查看下面的具体原因。</p>
      <p v-if="failed" class="result-warning">另有 {{ failed }} 个文件或项目被跳过，电脑里的原文件仍然保留。</p>
      <p v-if="warning" class="result-warning" role="alert">{{ warning }}</p>

      <section v-if="results.length" class="result-details data-table readable-table" aria-label="逐项清理结果">
        <div class="data-head"><span>项目名称</span><span>状态</span><span>处理结果</span><span>原位置</span><span>操作</span></div>
        <div v-for="item in visibleResults" :key="item.id" class="result-item data-row" :class="`status-${item.status}`">
          <strong class="data-title" :title="item.name">{{ item.name }}</strong>
          <span class="result-status">{{ statusLabels[item.status] || '未处理' }}</span>
          <span class="data-ellipsis" :title="resultMessage(item)">{{ resultMessage(item) }}</span>
          <span class="data-ellipsis" :title="item.path">{{ item.path || '—' }}</span>
          <div class="data-actions"><FileActionMenu v-if="item.path" :context="item.name"><el-button text size="small" @click="openItemLocation(item)">查看原位置</el-button></FileActionMenu></div>
        </div>
      </section>
      <el-pagination v-if="(resultTotal || results.length) > RESULT_PAGE_SIZE" :current-page="resultPage" small :page-size="RESULT_PAGE_SIZE" :total="resultTotal || results.length" :disabled="resultPageLoading" layout="prev, pager, next" @current-change="changeResultPage" />
      <div class="result-actions">
        <el-button v-if="count" size="large" @click="$emit('recycle')">查看回收站占用</el-button>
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
  font-size: 22px;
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
  --data-columns: minmax(180px, 1fr) 118px minmax(210px, 1.5fr) minmax(220px, 1.2fr) 108px;
  --data-min-width: 950px;
  width: min(1120px, 100%);
  margin: 0 0 22px;
  text-align: left;
}

.result-status {
  flex-shrink: 0;
  color: var(--green-soft);
  font-size: 12px;
}

.result-item:not(.status-trashed) .result-status {
  color: var(--amber);
}

.result-actions {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  justify-content: center;
}
</style>
