<script setup>
import { locatePath, confirmFileTrash, notifyTrashed } from '../utils/file-actions.mjs'
import { FILE_TRASH_LABEL } from '../utils/file-action-copy.mjs'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElEmpty, ElInputNumber, ElMessage } from 'element-plus'
import { Search as SearchIcon, Document, Grid } from '@element-plus/icons-vue'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/input-number/style/css'
import LocalExplainButton from '../components/LocalExplainButton.vue'
import ApplicationUninstallButton from '../components/ApplicationUninstallButton.vue'
import FileActionMenu from '../components/FileActionMenu.vue'
import ScanProgress from '../components/ScanProgress.vue'
import { scanRoot } from '../utils/scan-root.mjs'
import { measuredPercent } from '../utils/scan-percent.mjs'
import { groupSearchResults } from '../utils/search-groups.mjs'
const props = defineProps({ drives: { type: Array, default: () => [] } })
const emit = defineEmits(['daily-cleanup'])
const api = window.trashVoidAPI
let disposed = false, requestRevision = 0
onBeforeUnmount(() => { disposed = true; requestRevision++ })
const query = ref('')
const previewItem = ref(null)
const searchedQuery = ref('')
const drive = ref(props.drives[0]?.letter || 'C:')
const searchScope = ref(scanRoot(drive.value))
const minFileMB = ref(100)
const minSoftwareMB = ref(0)
const busy = ref(false)
const deleting = ref('')
const result = ref(null)
watch(result, () => { previewItem.value = null })
const status = ref('')
const stopFileChanges = api?.onFilesChanged?.(() => { requestRevision++; busy.value = false; result.value = null; status.value = '文件记录已更新，请主动重新搜索所选范围。' })
onBeforeUnmount(() => stopFileChanges?.())
const searchWarnings = computed(() => {
  const value = result.value
  if (!value) return ''
  const notes = []
  if (value.partial) notes.push(value.stopReason === 'cancelled' ? '已停止，仅显示已找到的部分结果。' : value.stopReason === 'time-limit' ? '已达到搜索时限，当前为部分结果。' : value.stopReason === 'result-limit' ? '已达到结果上限，当前为部分结果。' : '部分位置未完成搜索。')
  if (value.unreadable) notes.push(`${value.unreadable} 个位置无法读取。`)
  if (value.partial && value.skippedDirectories) notes.push(`已跳过 ${value.skippedDirectories} 个链接或系统管理目录。`)
  if (value.unknownSoftwareSizes) notes.push(`${value.unknownSoftwareSizes} 个应用大小尚未确认，可用“不限大小”查看。`)
  if (value.incompleteSoftwareSizes) notes.push(`${value.incompleteSoftwareSizes} 个应用只完成部分大小统计。`)
  if (value.softwareError) notes.push(String(value.softwareError))
  return notes.join(' ')
})
const ascending = ref(false)
const kind = ref('all')
const page = ref(1)
const pageLoading = ref(false)
const filtered = computed(() => (result.value?.items || []).filter(i => kind.value === 'all' || i.kind === kind.value).slice().sort((a,b) => ascending.value ? (a.bytes ?? Infinity) - (b.bytes ?? Infinity) : (b.bytes ?? -1) - (a.bytes ?? -1)))
watch(filtered, items => {
  if (previewItem.value && !items.some(item => item.id === previewItem.value.id && item.path === previewItem.value.path)) previewItem.value = null
})
const groups = computed(() => groupSearchResults(filtered.value, { ascending: ascending.value, query: searchedQuery.value }))
const groupsPerPage = 20
const visibleGroups = computed(() => result.value?.paged ? groups.value : groups.value.slice((page.value - 1) * groupsPerPage, page.value * groupsPerPage))
const expandedGroups = ref(new Set())
const groupLimits = ref({})
let openedFirstGroup = false
watch(groups, value => {
  page.value = Math.min(page.value, Math.max(1, Math.ceil(result.value?.paged ? result.value.total / 50 : value.length / groupsPerPage)))
  if (!openedFirstGroup && value.length) {
    expandedGroups.value = new Set([value[0].key]); openedFirstGroup = true
  }
})
function toggleGroup(key) {
  const expanded = new Set(expandedGroups.value)
  if (expanded.has(key)) expanded.delete(key)
  else expanded.add(key)
  expandedGroups.value = expanded
}
const progressPercent = ref(null)
const stop = api?.onSearchProgress?.(value => {
  if (!busy.value) return
  status.value = `${value.phase || '搜索中'}；已比对 ${Number(value.checked || 0).toLocaleString()} 个文件，找到 ${value.found || 0} 项`
  progressPercent.value = measuredPercent(value)
  if (value.items?.length && result.value?.items) result.value.items.push(...value.items)
})
onBeforeUnmount(() => { stop?.(); api?.cancelSearch() })
function applicationChanged(event) {
  const detail = event.detail
  if (detail?.status === 'removed' && detail.reference?.source === 'search' && result.value) {
    result.value.items = result.value.items.filter(item => item.id !== detail.reference.id)
  }
}
onMounted(() => window.addEventListener('trashvoid-applications-changed', applicationChanged))
onBeforeUnmount(() => window.removeEventListener('trashvoid-applications-changed', applicationChanged))
function size(bytes) {
  if (bytes == null) return '大小未知'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (bytes >= 1024 && i < 4) { bytes /= 1024; i++ }
  return `${bytes.toFixed(i ? 1 : 0)} ${units[i]}`
}
function sizeNote(item) {
  if (item.bytes == null) return ''
  if (item.sizeScope === 'executable-only') return '仅启动文件'
  if (item.sizePartial) return '已统计至少'
  return ''
}
async function loadSearchPage(value = 1) {
  page.value = value
  if (!result.value?.paged || !api?.searchPage) return
  const token = result.value.sessionToken
  pageLoading.value = true
  try {
    const loaded = await api.searchPage(token, (value - 1) * 50, ascending.value, kind.value)
    if (disposed || result.value?.sessionToken !== token) return
    openedFirstGroup = false; groupLimits.value = {}
    result.value = { ...result.value, ...loaded }
    status.value = `搜索完成：找到 ${loaded.total} 项，索引里共 ${Number(result.value.checked || 0).toLocaleString()} 个文件`
  } catch (error) { if (result.value?.sessionToken === token) status.value = error.message || '这页结果未能读取，请重新查找。' }
  finally { pageLoading.value = false }
}
watch([kind, ascending], () => { if (result.value?.paged && !busy.value && !pageLoading.value) loadSearchPage(1) })
watch(() => props.drives, value => { if (value.length && !value.some(item => item.letter === drive.value)) drive.value = value[0].letter })
watch(drive, () => { searchScope.value = scanRoot(drive.value) })
watch(searchScope, () => {
  if (busy.value) { requestRevision++; Promise.resolve(api?.cancelSearch?.()).catch(() => {}); busy.value = false }
  result.value = null; status.value = ''; page.value = 1
})
async function search() {
  if (busy.value || deleting.value) return
  const revision = ++requestRevision
  busy.value = true; result.value = { items: [] }; page.value = 1; progressPercent.value = null; status.value = ''
  searchedQuery.value = query.value
  expandedGroups.value = new Set(); groupLimits.value = {}; openedFirstGroup = false
  status.value = '正在识别应用并搜索文件…'
  try {
    if (!api) throw new Error('请在桌面版使用搜索')
    const loaded = await api.searchLocal(query.value, drive.value, {
      root: searchScope.value.trim(), minFileMB: Number(minFileMB.value ?? 0), minSoftwareMB: Number(minSoftwareMB.value ?? 0), kind: kind.value
    })
    if (disposed || revision !== requestRevision) return
    result.value = loaded
    status.value = `${result.value.stopReason === 'cancelled' ? '已停止' : '搜索完成'}：找到 ${result.value.total ?? result.value.items.length} 项，索引里共 ${Number(result.value.checked || 0).toLocaleString()} 个文件`
  } catch (error) { if (!disposed && revision === requestRevision) { result.value = null; status.value = error.message || '搜索失败，请重试' } }
  finally { if (revision === requestRevision) busy.value = false }
}
async function remove(item) {
  if (busy.value || deleting.value) return
  const snapshot = result.value
  const selectedId = item.id, selectedPath = item.path
  try {
    if (!await confirmFileTrash(item)) return
    if (disposed || busy.value || deleting.value || result.value !== snapshot || !snapshot?.items.some(candidate => candidate.id === selectedId && candidate.path === selectedPath && candidate.canDelete === true)) return
    deleting.value = item.id
    await api.trashSearch(selectedId)
    if (disposed) return
    if (result.value === snapshot) result.value.items = result.value.items.filter(i => i.id !== item.id)
    notifyTrashed()
  } catch (error) { if (error !== 'cancel' && error !== 'close') ElMessage.error(error.message || '操作失败') }
  finally { deleting.value = '' }
}
function locate(item) { return locatePath(item.path) }
</script>

<template>
  <main class="search-page workspace-page">
    <section class="workspace-panel">
    <header class="workspace-heading"><h1>搜索应用和文件</h1></header>
    <p class="workspace-lead">名称可留空；修改大小条件后，重新搜索即可。</p>
    <form @submit.prevent="search">
      <el-input v-model="query" maxlength="2000" placeholder="搜索名称或完整路径" aria-label="搜索名称或路径" clearable :disabled="busy || !!deleting"><template #prefix><el-icon><SearchIcon /></el-icon></template></el-input>
      <el-select v-model="drive" :disabled="busy || !!deleting" aria-label="范围所在磁盘"><el-option v-for="d in drives" :key="d.letter" :label="d.letter" :value="d.letter" /></el-select>
      <el-button type="primary" native-type="submit" :disabled="!!deleting" :loading="busy">搜索</el-button>
      <el-button v-if="busy" @click="api.cancelSearch()">停止</el-button>
    </form>
    <div class="search-filter-bar">
      <div class="filters">
        <div class="search-segment" role="tablist" aria-label="结果类型">
          <button type="button" role="tab" class="search-segment-btn" :class="{ 'is-active': kind === 'all' }" :aria-selected="kind === 'all'" :disabled="busy || !!deleting" @click="kind = 'all'; page = 1">全部</button>
          <button type="button" role="tab" class="search-segment-btn" :class="{ 'is-active': kind === 'software' }" :aria-selected="kind === 'software'" :disabled="busy || !!deleting" @click="kind = 'software'; page = 1">只搜应用</button>
          <button type="button" role="tab" class="search-segment-btn" :class="{ 'is-active': kind === 'file' }" :aria-selected="kind === 'file'" :disabled="busy || !!deleting" @click="kind = 'file'; page = 1">只搜文件</button>
        </div>
        <el-button @click="ascending = !ascending; page = 1">大小：{{ ascending ? '从小到大' : '从大到小' }}</el-button>
      </div>
      <span class="search-filter-divider" aria-hidden="true"></span>
      <div class="size-options">
        <label class="search-size-field"><span>文件至少</span><el-input-number v-model="minFileMB" :controls="false" :min="0" :max="104857600" :step="10" :disabled="busy || !!deleting" aria-label="文件最小大小MB" /><span>MB</span></label>
        <label class="search-size-field"><span>应用至少</span><el-input-number v-model="minSoftwareMB" :controls="false" :min="0" :max="104857600" :step="100" :disabled="busy || !!deleting" aria-label="应用最小大小MB" /><span>MB</span></label>
        <el-button :disabled="busy || !!deleting" @click="minFileMB = 0; minSoftwareMB = 0">不限大小</el-button>
      </div>
    </div>
    <div class="search-information">
      <span v-if="status && !busy" class="search-status" role="status">{{ status }}</span>
      <span v-if="!busy && result?.searchedRoots?.length" class="scope-note">范围：{{ result.searchedRoots.join('、') }}</span>
      <span v-if="result?.filteredBySize" class="search-filtered-count">{{ result.filteredBySize }} 项未达到大小条件</span>

    </div>
    <p v-if="!busy && searchWarnings" class="search-notice" role="status">{{ searchWarnings }}</p>
    <ScanProgress v-if="busy" playable :percentage="progressPercent" :label="status || '正在搜索'" />
    <div class="search-workbench" :class="{ 'has-preview': previewItem }"><div class="search-list-column" tabindex="0" role="region" aria-label="搜索结果清单">
    <section v-for="group in visibleGroups" :key="group.key" class="search-folder-group">
      <button type="button" class="search-folder-heading" :aria-expanded="expandedGroups.has(group.key)" @click="toggleGroup(group.key)">
        <span class="folder-chevron" aria-hidden="true">{{ expandedGroups.has(group.key) ? '▾' : '▸' }}</span>
        <span class="folder-title"><strong>{{ group.name }}</strong><span v-if="group.path" class="folder-path">{{ group.path }}</span></span>
        <span class="folder-counts"><span>{{ group.apps ? `${group.apps} 个应用 · ` : '' }}{{ group.files }} 个匹配文件</span><span v-if="group.files">{{ group.unknownFiles ? '已知文件合计' : '匹配文件合计' }} {{ size(group.fileBytes) }}{{ group.unknownFiles ? ` · ${group.unknownFiles} 项大小未知` : '' }}</span></span>
      </button>
    <div v-if="expandedGroups.has(group.key)" class="search-results data-table readable-table">
      <div class="data-head"><span>名称与位置</span><span>类型</span><span>占用空间</span><span>操作</span></div>
      <article v-for="item in group.items.slice(0, groupLimits[group.key] || 50)" :key="item.id" class="search-result data-row" :class="{ selected: !!previewItem && previewItem.id === item.id }">
        <div class="data-cell search-ident"><span class="search-item-icon" aria-hidden="true"><el-icon><Grid v-if="item.kind === 'software'" /><Document v-else /></el-icon></span><div class="search-ident-copy"><button class="search-preview-link data-title" type="button" :aria-pressed="!!previewItem && previewItem.id === item.id" @click="previewItem = item">{{ item.name }}</button><span v-if="item.path" class="data-path" :title="item.path">{{ item.path }}</span></div></div>
        <span class="data-cell data-ellipsis">{{ item.kind === 'software' ? (item.purposeLabel === '软件' ? '应用' : item.purposeLabel || '应用') : item.contentLabel || '文件' }}</span>
        <div class="data-cell search-size" :title="item.sizeScope === 'executable-only' ? '仅统计到启动文件，完整应用大小尚未确认' : ''"><strong class="data-size">{{ size(item.bytes) }}</strong><span v-if="sizeNote(item)" class="data-subtitle">{{ sizeNote(item) }}</span></div>
        <div class="actions data-actions"><FileActionMenu :context="item.name"><el-button size="small" @click="locate(item)">位置</el-button><LocalExplainButton v-if="item.path" :path="item.path" :bytes="item.bytes" label="识别" /><ApplicationUninstallButton v-if="item.kind === 'software'" :name="item.name" :reference="{ source: 'search', id: item.id }" /><el-button v-else-if="item.canDelete" size="small" type="danger" plain :disabled="busy || !!deleting" :loading="deleting === item.id" @click="remove(item)">{{ FILE_TRASH_LABEL }}</el-button><el-button v-else-if="item.managementAction === 'daily-cleanup'" size="small" :disabled="busy" @click="emit('daily-cleanup')">日常清理</el-button></FileActionMenu></div>
      </article>
    </div>
      <el-button v-if="expandedGroups.has(group.key) && group.items.length > (groupLimits[group.key] || 50)" class="group-more" size="small" @click="groupLimits[group.key] = (groupLimits[group.key] || 50) + 50">展开更多（剩余 {{ group.items.length - (groupLimits[group.key] || 50) }} 项）</el-button>
    </section>
    <div v-if="!result && !busy" class="workspace-empty"><p>输入名称或完整路径，点击“搜索”查看应用和文件。</p></div>
    <el-empty v-else-if="result && !busy && !filtered.length" class="workspace-empty" :image-size="80" description="当前条件下没有结果，可降低最小大小、切换磁盘或输入完整路径" />
    </div><aside v-if="previewItem" class="search-preview" aria-label="选中文件预览"><span class="preview-file-icon" aria-hidden="true"><el-icon><Grid v-if="previewItem.kind === 'software'" /><Document v-else /></el-icon></span><div class="preview-heading"><h2>{{ previewItem.name }}</h2><button type="button" class="search-preview-link" @click="previewItem = null">收起</button></div><strong class="preview-size">{{ size(previewItem.bytes) }}</strong><p>{{ previewItem.path }}</p><p>{{ previewItem.reason || previewItem.contentLabel || '先确认用途，再决定如何处理。' }}</p><LocalExplainButton v-if="previewItem.path" :path="previewItem.path" label="识别用途" /><el-button size="small" @click="locate(previewItem)">位置</el-button></aside></div>
    <p v-if="result?.paged && result.total > 50" class="page-note">共 {{ result.total.toLocaleString() }} 个匹配项 · 第 {{ page }} / {{ Math.max(1, Math.ceil(result.total / 50)) }} 页</p>
    <el-pagination v-if="result?.paged && result.total > 50" :current-page="page" :page-size="50" :total="result.total" :disabled="pageLoading" layout="prev, pager, next, jumper" :pager-count="5" role="navigation" aria-label="搜索结果分页" @current-change="loadSearchPage" />
    <el-pagination v-else-if="!result?.paged && groups.length > groupsPerPage" v-model:current-page="page" :page-size="groupsPerPage" :total="groups.length" layout="prev, pager, next" role="navigation" aria-label="文件夹分组分页" />
    <p v-if="groups.length" class="grouping-note">{{ result?.paged ? '本页' : '共' }} {{ groups.length }} 组、{{ groups.reduce((sum, group) => sum + group.items.length, 0) }} 个匹配项目</p>
    </section>
  </main>
</template>
<style scoped>
.search-page .workspace-heading{margin-bottom:4px}.search-page .workspace-lead{margin-bottom:4px}
.search-information{display:flex;align-items:baseline;flex-wrap:wrap;gap:6px 18px;margin:4px 0 10px;color:#607890;font-size:12px;line-height:1.7}.search-status{font-size:13px}.search-details{margin-left:auto;min-width:0}.search-details summary{padding:2px 0;white-space:normal}.search-details summary.partial-summary{color:#99691f}.search-details[open]{flex-basis:100%;margin-left:0}.search-details-body{margin-top:7px;padding:10px 14px;border:1px solid #dce6ef;border-radius:8px;background:#fff}.search-details-body p{margin:4px 0;font-size:12px}.search-details-body .notice{margin-bottom:7px;padding:8px 10px}.search-details summary:focus-visible{outline:3px solid #86c5ea;outline-offset:2px}@media(max-width:720px){.search-information{gap:4px 12px}.search-details{margin-left:0}}
.search-folder-group{margin:0 0 var(--page-group-gap);border:1px solid var(--line);border-radius:6px;overflow:hidden;background:#fff}.search-folder-heading{width:100%;display:flex;align-items:center;gap:12px;border:0;padding:13px 16px;background:var(--panel-2);color:var(--text);font:inherit;text-align:left;cursor:pointer}.search-folder-heading:hover{background:var(--accent-soft)}.search-folder-heading:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}.folder-chevron{flex:0 0 14px}.folder-title{flex:1;min-width:0;display:grid;gap:4px}.folder-title strong{font-size:14px;overflow-wrap:anywhere}.folder-path{font-size:12px;color:var(--muted);overflow-wrap:anywhere}.folder-counts{display:grid;gap:4px;font-size:12px;text-align:right;flex-shrink:0}.grouping-note{font-size:12px;line-height:1.6}.page-note{margin:14px 0 0;font-size:12px;color:#607890}.group-more{margin:12px 16px}.search-folder-group .search-results{border:0;border-radius:0}@media(max-width:720px){.search-folder-heading{flex-wrap:wrap}.folder-counts{flex-basis:100%;padding-left:26px;text-align:left}}
.size-options{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:18px}.size-options label{display:flex;align-items:center;gap:6px;font-size:12px}.filters{flex-wrap:wrap}.filters small,.scope-note{font-size:12px;color:#607890}.scope-note{overflow-wrap:anywhere}summary{font-size:12px;color:#3974a1;cursor:pointer}
form,.filters{display:flex;align-items:center;gap:10px;margin-bottom:14px}form .el-input{flex:1;min-width:0}.el-select{width:150px;flex-shrink:0}.search-results{--data-columns:minmax(320px,1fr) 120px 120px 214px;--data-min-width:860px}.actions.data-actions{justify-content:flex-start;flex-wrap:wrap}p{font-size:13px;color:#607890;line-height:1.65}.notice{background:#fff5dc;padding:12px;border-radius:8px}@media(max-width:720px){form{flex-wrap:wrap}form .el-input{flex-basis:100%}}
</style>

<style scoped>
.search-workbench{min-width:0}.search-workbench.has-preview{display:grid;grid-template-columns:minmax(0,1fr) minmax(220px,28%);gap:28px;align-items:start}.search-list-column{min-width:0}.search-preview{position:sticky;top:20px;min-width:0;padding:24px;border-left:1px solid var(--line);background:var(--panel-2);border-radius:12px}.preview-heading{display:flex;justify-content:space-between;align-items:start;gap:10px}.preview-heading h2{font-size:16px;margin:0;overflow-wrap:anywhere}.preview-size{display:block;font-size:28px;font-weight:500;margin:24px 0}.search-preview p{font-size:12px;line-height:1.7;color:var(--muted);overflow-wrap:anywhere}.search-preview-link{padding:0;border:0;background:transparent;font:inherit;text-align:left;color:var(--accent);cursor:pointer}.search-preview-link:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.search-workbench.has-preview :deep(.data-head){display:none}.search-workbench.has-preview :deep(.data-row){display:flex;flex-wrap:wrap}.search-workbench.has-preview :deep(.data-row>.data-cell:first-child){flex-basis:100%}@media(max-width:1000px){.search-workbench.has-preview{grid-template-columns:1fr}.search-preview{position:static;grid-row:1;padding:18px}.preview-size{margin:12px 0}}
</style>

<style scoped>
.search-list-column{max-height:calc(100dvh - 370px);min-height:180px;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable;padding-right:10px}.search-list-column:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.search-preview{top:0;max-height:calc(100dvh - 370px);overflow-y:auto}.search-workbench.has-preview{align-items:start}.search-list-column .search-folder-heading{position:sticky;top:0;z-index:2;background:var(--panel-2)}
@media(max-width:1000px){.search-preview{max-height:none}.search-list-column{max-height:60dvh}}
</style>

<style scoped>
.search-page.workspace-page{height:100dvh;min-height:0;padding-bottom:16px;overflow:hidden}.search-page>.workspace-panel{height:100%;min-height:0;margin-inline:-6px;padding-inline:6px;overflow-y:auto;scrollbar-width:thin}.search-page .workspace-heading{margin-bottom:8px}.search-page .workspace-lead{font-size:11px;color:var(--muted);margin-bottom:18px}.search-page form{margin-bottom:14px;gap:10px}.search-page form>.el-input{font-size:14px}.search-page form :deep(.el-input__wrapper){min-height:40px;border-radius:8px}.search-page form>.el-select{width:110px}.search-page form>.el-button{min-height:40px;padding-inline:24px}.search-filter-bar{display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;margin-bottom:12px}.search-filter-bar .filters,.search-filter-bar .size-options{margin:0;gap:8px}.search-filter-bar .filters>.el-select{width:130px}.search-information{margin:0 0 14px;gap:5px 16px;color:var(--muted)}.search-status{font-size:12px}.search-details-body{max-height:140px;overflow-y:auto}.search-workbench,.search-workbench.has-preview{display:grid;grid-template-columns:minmax(0,1fr);flex:1 1 0;min-height:180px;overflow:auto;gap:24px;align-items:stretch}.search-workbench.has-preview{grid-template-columns:minmax(0,1fr) minmax(260px,29%)}.search-list-column{max-height:none;min-height:0;height:100%;scrollbar-width:thin}.search-list-column:has(>.workspace-empty){padding-right:0;scrollbar-gutter:auto}.search-folder-group{border:0;border-bottom:1px solid var(--line);border-radius:0;margin-bottom:18px;overflow:visible}.search-folder-heading{border-radius:8px;padding:12px 14px}.folder-title strong{font-size:13px}.folder-path,.folder-counts{font-size:11px}.search-results{--data-columns:minmax(0,1fr) 95px 100px 86px;--data-min-width:0}.search-workbench.has-preview :deep(.data-head){display:grid}.search-workbench.has-preview :deep(.data-row){display:grid}.search-workbench.has-preview :deep(.data-row>.data-cell:first-child){flex-basis:auto}.search-result.data-row{min-height:76px;padding:14px 12px;align-items:center;gap:12px}.search-result.selected{background:var(--accent-soft)}.search-result>.search-ident{display:flex;flex-direction:row;align-items:center;gap:12px;min-width:0}.search-item-icon{display:grid;place-items:center;flex:0 0 34px;width:34px;height:38px;border-radius:8px;background:var(--panel-2);color:var(--accent);font-size:19px}.search-ident-copy{min-width:0;display:flex;flex-direction:column;gap:5px}.search-ident-copy>.data-path{font-size:11px;white-space:normal;overflow-wrap:anywhere}.search-ident-copy>.data-title{font-size:13px;font-weight:500;color:var(--text);overflow-wrap:anywhere}.search-size>.data-size{font-size:13px}.search-workbench>.search-preview{position:static;grid-row:auto;min-height:0;height:100%;max-height:100%;padding:24px 20px;overflow-y:auto;scrollbar-width:thin}.preview-file-icon{display:grid;place-items:center;width:56px;height:64px;background:var(--accent-soft);color:var(--accent);border-radius:12px;font-size:29px;margin-bottom:20px}.preview-heading h2{font-size:16px;line-height:1.5}.preview-size{font-size:30px;font-weight:500;margin:22px 0}.search-preview p{font-size:12px;line-height:1.8}.page-note,.grouping-note{margin:8px 0 0;font-size:11px;color:var(--muted)}.search-page :deep(.el-pagination){flex-shrink:0;margin-top:8px}.search-list-column>.workspace-empty{height:100%;min-height:200px;margin:0}
@media(max-width:1050px){.search-filter-bar{gap:10px}.search-results{--data-columns:minmax(0,1fr) 74px 80px 64px}.search-workbench.has-preview{grid-template-columns:minmax(0,1fr) 250px;gap:18px}.search-filter-bar .size-options{gap:8px}.search-item-icon{width:28px;flex-basis:28px}}
@media(max-width:850px){.search-workbench.has-preview{display:block}.search-workbench.has-preview>.search-list-column{height:auto;max-height:45dvh;min-height:180px}.search-workbench.has-preview>.search-preview{height:auto;max-height:45dvh;min-height:220px;margin-top:18px}.search-folder-heading{gap:8px}.search-filter-bar .filters{flex-wrap:wrap}.search-ident-copy>.data-path{white-space:normal}.search-result.data-row{gap:8px;padding-inline:8px}.search-item-icon{display:none}}
</style>

<style scoped>
.search-notice{margin:0 0 12px;padding:8px 12px;background:#fff5dc;color:var(--amber);font-size:12px;line-height:1.7;max-height:100px;overflow:auto}.search-filtered-count{font-size:11px;color:var(--muted)}
/* 和应用页一致：行更紧凑，名称与路径两行，其余信息进右侧预览。 */
.search-result.data-row{min-height:56px;padding:9px 12px}
.search-ident-copy{gap:3px}
.preview-size{font-size:26px;margin:18px 0}
.search-workbench.has-preview>.search-preview{padding:22px 20px}
.search-segment{display:inline-grid;grid-auto-flow:column;grid-auto-columns:1fr;padding:3px;border-radius:10px;background:var(--fill,#eef1f6)}
.search-segment-btn{border:0;background:transparent;color:var(--muted);font:inherit;font-size:13px;font-weight:500;padding:6px 14px;border-radius:7.5px;cursor:pointer;white-space:nowrap;transition:background-color .16s cubic-bezier(0.22,1,0.36,1),color .16s cubic-bezier(0.22,1,0.36,1),box-shadow .16s cubic-bezier(0.22,1,0.36,1)}
.search-segment-btn:hover:not(:disabled){color:var(--text)}
.search-segment-btn.is-active{background:#ffffff;color:var(--text);font-weight:600;box-shadow:0 1px 3px rgba(15,23,42,.08),0 0 0 .5px rgba(15,23,42,.06)}
.search-segment-btn:disabled{cursor:not-allowed;opacity:.6}
.search-segment-btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media(prefers-reduced-motion:reduce){.search-segment-btn{transition:none}}
</style>
