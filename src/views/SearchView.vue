<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import AiExplainButton from '../components/AiExplainButton.vue'
defineProps({ drives: { type: Array, default: () => [] } })
defineEmits(['back'])
const api = window.trashVoidAPI
const query = ref('')
const drive = ref('all')
const minFileMB = ref(100)
const minSoftwareMB = ref(0)
const busy = ref(false)
const deleting = ref('')
const result = ref(null)
const status = ref('设置最小大小后搜索；填 0 表示不限大小。名称留空可按大小查找。')
const ascending = ref(false)
const kind = ref('all')
const page = ref(1)
const filtered = computed(() => (result.value?.items || []).filter(i => kind.value === 'all' || i.kind === kind.value).slice().sort((a,b) => ascending.value ? (a.bytes ?? Infinity) - (b.bytes ?? Infinity) : (b.bytes ?? -1) - (a.bytes ?? -1)))
const visible = computed(() => filtered.value.slice((page.value - 1) * 50, page.value * 50))
const stop = api?.onSearchProgress?.(value => {
  if (!busy.value) return
  status.value = `${value.phase || '搜索中'}；已检查 ${Number(value.checked || 0).toLocaleString()} 个文件，找到 ${value.found || 0} 项`
  if (value.items?.length) result.value.items.push(...value.items)
})
onBeforeUnmount(() => { stop?.(); api?.cancelSearch() })
function size(bytes) {
  if (bytes == null) return '大小未知'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (bytes >= 1024 && i < 4) { bytes /= 1024; i++ }
  return `${bytes.toFixed(i ? 1 : 0)} ${units[i]}`
}
async function search() {
  if (busy.value || deleting.value) return
  busy.value = true; result.value = { items: [] }; page.value = 1
  status.value = '正在识别应用并搜索文件…'
  try {
    if (!api) throw new Error('请在桌面版使用搜索')
    result.value = await api.searchLocal(query.value, drive.value === 'all' ? '' : drive.value, {
      minFileMB: Number(minFileMB.value ?? 0), minSoftwareMB: Number(minSoftwareMB.value ?? 0), kind: kind.value
    })
    status.value = `${result.value.stopReason === 'cancelled' ? '已停止' : '本轮搜索结束'}：找到 ${result.value.items.length} 项，检查 ${Number(result.value.checked || 0).toLocaleString()} 个文件`
  } catch (error) { result.value = null; status.value = error.message || '搜索失败，请重试' }
  finally { busy.value = false }
}
async function remove(item) {
  if (busy.value || deleting.value) return
  try {
    await ElMessageBox.confirm(`${item.plainSummary || ''}\n${item.path}\n确认将此文件移入回收站？`, '确认删除', { confirmButtonText: '移入回收站', cancelButtonText: '保留', type: 'warning' })
    deleting.value = item.id
    await api.trashSearch(item.id)
    result.value.items = result.value.items.filter(i => i.id !== item.id)
    page.value = Math.min(page.value, Math.max(1, Math.ceil(filtered.value.length / 50)))
    ElMessage.success('已移入回收站，可在回收站恢复')
  } catch (error) { if (error !== 'cancel' && error !== 'close') ElMessage.error(error.message || '操作失败') }
  finally { deleting.value = '' }
}
async function locate(item) {
  try { await api.showItemInFolder(item.path) } catch { ElMessage.error('无法打开位置，文件可能已移动') }
}
</script>

<template>
  <main class="search-page">
    <header><h1>搜索应用和文件</h1><el-button @click="$emit('back')">返回主页</el-button></header>
    <form @submit.prevent="search">
      <el-input v-model="query" maxlength="2000" placeholder="名称或完整路径；留空则按大小搜索" clearable :disabled="busy || !!deleting" />
      <el-select v-model="drive" :disabled="busy || !!deleting" aria-label="搜索范围"><el-option label="所有磁盘" value="all" /><el-option v-for="d in drives" :key="d.letter" :label="d.letter" :value="d.letter" /></el-select>
      <el-button type="primary" native-type="submit" :disabled="!!deleting" :loading="busy">搜索</el-button>
      <el-button v-if="busy" @click="api.cancelSearch()">停止</el-button>
    </form>
    <div class="size-options">
      <label>文件至少 <el-input-number v-model="minFileMB" :min="0" :max="104857600" :precision="2" :step="10" :disabled="busy || !!deleting" aria-label="文件最小大小MB" /> MB</label>
      <label>应用至少 <el-input-number v-model="minSoftwareMB" :min="0" :max="104857600" :precision="2" :step="100" :disabled="busy || !!deleting" aria-label="应用最小大小MB" /> MB</label>
      <el-button :disabled="busy || !!deleting" @click="minFileMB = 0; minSoftwareMB = 0">不限大小</el-button>
    </div>
    <div class="filters"><el-select v-model="kind" :disabled="busy || !!deleting" @change="page = 1" aria-label="结果类型"><el-option label="应用和文件" value="all"/><el-option label="只搜应用" value="software"/><el-option label="只搜文件" value="file"/></el-select><el-button @click="ascending = !ascending; page = 1">大小：{{ ascending ? '从小到大' : '从大到小' }}</el-button><small>调整范围或大小后，点击搜索重新查找。</small></div>
    <p role="status">{{ status }}</p>
    <el-progress v-if="busy" :percentage="100" :indeterminate="true" :show-text="false" />
    <p v-if="!busy && result?.partial" class="notice">
      当前为部分结果。
      <span v-if="result.stopReason === 'cancelled'">搜索已停止，已找到的内容会保留。</span>
      <span v-if="result.stopReason === 'time-limit'">达到本轮 {{ result.maxDurationMs / 1000 }} 秒的搜索时限。</span>
      <span v-if="result.stopReason === 'result-limit'">达到本轮 {{ result.maxResults }} 项结果上限。</span>
      <span v-if="result.unreadable">{{ result.unreadable }} 个位置无法读取。</span>
      <span v-if="result.unknownSoftwareSizes">{{ result.unknownSoftwareSizes }} 个应用大小未知或尚未统计完整；选择“不限大小”可查看已匹配的应用。</span>
      <span v-if="result.incompleteSoftwareSizes">{{ result.incompleteSoftwareSizes }} 个应用文件夹仅完成部分统计，大小显示为已读到的容量。</span>
      {{ result.softwareError }} 可选择单个磁盘、输入更具体的名称或完整路径后重试。
    </p>
    <p v-if="!busy && result?.searchedRoots?.length" class="scope-note">本次范围：{{ result.searchedRoots.join('、') }}。{{ result.filteredBySize || 0 }} 项名称匹配但未达到大小要求。{{ result.skippedDirectories ? `已跳过 ${result.skippedDirectories} 个链接或系统管理目录。` : '' }}</p>
    <article v-for="item in visible" :key="item.id">
      <div class="details"><strong>{{ item.name }}</strong><span class="size">{{ item.sizeScope === 'executable-only' ? '仅启动文件 ' : item.sizePartial && item.bytes != null ? '已统计至少 ' : item.sizeScope === 'registry-estimate' ? '系统登记约 ' : '' }}{{ size(item.bytes) }} · {{ item.kind === 'software' ? (item.purposeLabel === '软件' ? '应用' : item.purposeLabel || '应用') : '文件' }}</span><div class="path">{{ item.path }}</div><p>{{ item.purposeSummary || item.plainSummary || item.what || '暂时无法确认用途，建议先打开位置查看。' }}</p><small v-if="item.sizeScope === 'executable-only'">启动程序位于磁盘根目录或公共目录，完整应用大小尚未确认。</small><AiExplainButton v-if="item.kind !== 'software'" :path="item.path" label="AI 进一步解释" /></div>
      <div class="actions"><el-button @click="locate(item)">打开位置</el-button><el-button v-if="item.kind === 'software'" @click="api.openUninstallSettings()">卸载应用</el-button><el-button v-else type="danger" plain :disabled="busy || !item.canDelete || !!deleting" :loading="deleting === item.id" @click="remove(item)">{{ item.canDelete ? '移入回收站' : '已保护' }}</el-button></div>
    </article>
    <el-empty v-if="result && !busy && !filtered.length" description="当前条件下没有结果，可降低最小大小、切换磁盘或输入完整路径" />
    <el-pagination v-if="filtered.length > 50" v-model:current-page="page" :page-size="50" :total="filtered.length" layout="prev, pager, next, total" />
  </main>
</template>
<style scoped>
.size-options{display:flex;align-items:center;flex-wrap:wrap;gap:16px;margin-bottom:18px}.size-options label{display:flex;align-items:center;gap:8px;font-size:13px}.size-options .el-input-number{width:145px}.filters{flex-wrap:wrap}.filters small,.scope-note{font-size:12px;color:#607890}.scope-note{overflow-wrap:anywhere}summary{font-size:12px;color:#3974a1;cursor:pointer}
.search-page{max-width:1120px;margin:auto;padding:32px;color:#18324b}header,form,.filters{display:flex;align-items:center;gap:14px;margin-bottom:20px}header{justify-content:space-between}h1{font-size:24px}form .el-input{flex:1} .el-select{width:150px;flex-shrink:0}article{display:flex;align-items:center;gap:20px;padding:20px 0;border-bottom:1px solid #e0e9ef}.details{flex:1;min-width:0}.size{margin-left:16px;color:#607890}.path{overflow-wrap:anywhere;color:#6b8194;font-size:13px;margin-top:8px}p{font-size:14px;color:#607890}.notice{background:#fff5dc;padding:12px;border-radius:8px}.actions{display:flex;gap:8px;flex-wrap:wrap}@media(max-width:720px){form,article{flex-wrap:wrap}.details{flex-basis:100%}}
</style>
