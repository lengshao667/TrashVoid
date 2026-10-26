<script setup>
import { locatePath, confirmFileTrash, notifyTrashed } from '../utils/file-actions.mjs'
import { FILE_TRASH_LABEL } from '../utils/file-action-copy.mjs'
import { purposeText } from '../utils/core-explanation.mjs'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import LocalExplainButton from '../components/LocalExplainButton.vue'
import ApplicationUninstallButton from '../components/ApplicationUninstallButton.vue'
import FileActionMenu from '../components/FileActionMenu.vue'
import ScanProgress from '../components/ScanProgress.vue'
import { scanRoot } from '../utils/scan-root.mjs'
import { groupSearchResults } from '../utils/search-groups.mjs'
const props = defineProps({ drives: { type: Array, default: () => [] } })
const emit = defineEmits(['daily-cleanup'])
const api = window.trashVoidAPI
let disposed = false
onBeforeUnmount(() => { disposed = true })
const query = ref('')
const searchedQuery = ref('')
const drive = ref(props.drives[0]?.letter || 'C:')
const searchScope = ref(scanRoot(drive.value))
const minFileMB = ref(100)
const minSoftwareMB = ref(0)
const busy = ref(false)
const deleting = ref('')
const result = ref(null)
const status = ref('')
const stopFileChanges = api?.onFilesChanged?.(() => { result.value = null; status.value = '文件记录已更新，请主动重新搜索所选范围。' })
onBeforeUnmount(() => stopFileChanges?.())
const detailsLabel = computed(() => {
  const value = result.value
  if (!value?.partial) return '搜索详情'
  return '部分结果 · 查看原因'
})
const ascending = ref(false)
const kind = ref('all')
const page = ref(1)
const pageLoading = ref(false)
const filtered = computed(() => (result.value?.items || []).filter(i => kind.value === 'all' || i.kind === kind.value).slice().sort((a,b) => ascending.value ? (a.bytes ?? Infinity) - (b.bytes ?? Infinity) : (b.bytes ?? -1) - (a.bytes ?? -1)))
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
const stop = api?.onSearchProgress?.(value => {
  if (!busy.value) return
  status.value = `${value.phase || '搜索中'}；已检查 ${Number(value.checked || 0).toLocaleString()} 个文件，找到 ${value.found || 0} 项`
  if (value.items?.length) result.value.items.push(...value.items)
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
    status.value = `搜索完成：找到 ${loaded.total} 项，检查 ${Number(result.value.checked || 0).toLocaleString()} 个文件`
  } catch (error) { status.value = error.message || '这页结果未能读取，请重新查找。' }
  finally { pageLoading.value = false }
}
watch([kind, ascending], () => { if (result.value?.paged && !busy.value && !pageLoading.value) loadSearchPage(1) })
watch(() => props.drives, value => { if (value.length && !value.some(item => item.letter === drive.value)) drive.value = value[0].letter })
watch(drive, () => { searchScope.value = scanRoot(drive.value) })
watch(searchScope, () => { result.value = null; status.value = ''; page.value = 1 })
async function search() {
  if (busy.value || deleting.value) return
  busy.value = true; result.value = { items: [] }; page.value = 1
  searchedQuery.value = query.value
  expandedGroups.value = new Set(); groupLimits.value = {}; openedFirstGroup = false
  status.value = '正在识别应用并搜索文件…'
  try {
    if (!api) throw new Error('请在桌面版使用搜索')
    const loaded = await api.searchLocal(query.value, drive.value, {
      root: searchScope.value.trim(), minFileMB: Number(minFileMB.value ?? 0), minSoftwareMB: Number(minSoftwareMB.value ?? 0), kind: kind.value
    })
    if (disposed) return
    result.value = loaded
    status.value = `${result.value.stopReason === 'cancelled' ? '已停止' : '搜索完成'}：找到 ${result.value.total ?? result.value.items.length} 项，检查 ${Number(result.value.checked || 0).toLocaleString()} 个文件`
  } catch (error) { result.value = null; status.value = error.message || '搜索失败，请重试' }
  finally { busy.value = false }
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
    result.value.items = result.value.items.filter(i => i.id !== item.id)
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
    <form @submit.prevent="search">
      <el-input v-model="query" maxlength="2000" placeholder="名称或完整路径；留空则按大小搜索" aria-label="搜索名称或路径" clearable :disabled="busy || !!deleting" />
      <el-select v-model="drive" :disabled="busy || !!deleting" aria-label="范围所在磁盘"><el-option v-for="d in drives" :key="d.letter" :label="d.letter" :value="d.letter" /></el-select>
      <el-button type="primary" native-type="submit" :disabled="!!deleting" :loading="busy">搜索</el-button>
      <el-button v-if="busy" @click="api.cancelSearch()">停止</el-button>
    </form>
    <div class="size-options">
      <label>文件至少 <el-input-number v-model="minFileMB" :min="0" :max="104857600" :precision="2" :step="10" :disabled="busy || !!deleting" aria-label="文件最小大小MB" /> MB</label>
      <label>应用至少 <el-input-number v-model="minSoftwareMB" :min="0" :max="104857600" :precision="2" :step="100" :disabled="busy || !!deleting" aria-label="应用最小大小MB" /> MB</label>
      <el-button :disabled="busy || !!deleting" @click="minFileMB = 0; minSoftwareMB = 0">不限大小</el-button>
    </div>
    <div class="filters"><el-select v-model="kind" :disabled="busy || !!deleting" @change="page = 1" aria-label="结果类型"><el-option label="应用和文件" value="all"/><el-option label="只搜应用" value="software"/><el-option label="只搜文件" value="file"/></el-select><el-button @click="ascending = !ascending; page = 1">大小：{{ ascending ? '从小到大' : '从大到小' }}</el-button><small>调整范围或大小后，点击搜索重新查找。</small></div>
    <div class="search-information">
      <span v-if="status" class="search-status" role="status">{{ status }}</span>
      <span v-if="!busy && result?.searchedRoots?.length" class="scope-note">范围：{{ result.searchedRoots.join('、') }}</span>
      <details v-if="result && !busy" class="search-details">
        <summary :class="{ 'partial-summary': result.partial }">{{ detailsLabel }}</summary>
        <div class="search-details-body">
    <p v-if="result.partial" class="notice">
      <span v-if="result.stopReason === 'cancelled'">搜索已停止，已找到的内容会保留。</span>
      <span v-if="result.stopReason === 'time-limit'">达到本轮 {{ result.maxDurationMs / 1000 }} 秒的搜索时限。</span>
      <span v-if="result.stopReason === 'result-limit'">达到本轮 {{ result.maxResults }} 项结果上限。</span>
      <span v-if="result.unreadable">{{ result.unreadable }} 个位置无法读取。</span>
      <span v-if="result.unknownSoftwareSizes">{{ result.unknownSoftwareSizes }} 个应用大小未知或尚未统计完整；选择“不限大小”可查看已匹配的应用。</span>
      <span v-if="result.incompleteSoftwareSizes">{{ result.incompleteSoftwareSizes }} 个应用文件夹仅完成部分统计，大小显示为已读到的容量。</span>
      {{ result.softwareError }} 可缩小所选目录或核对读取权限后重试。
    </p>
    <p>{{ result.filteredBySize || 0 }} 项名称匹配但未达到大小要求。{{ result.skippedDirectories ? `已跳过 ${result.skippedDirectories} 个指向其他位置的入口或系统管理的文件夹。` : '' }}</p>
    <p v-if="groups.length">优先合并到搜索词命中的上层文件夹，点击标题展开或收起；同名文件夹按完整路径区分。文件合计只计算这次找到的文件，不加上应用大小。分组按组内最大文件或应用排序。</p>
        </div>
      </details>
    </div>
    <ScanProgress v-if="busy" playable />
    <section v-for="group in visibleGroups" :key="group.key" class="search-folder-group">
      <button type="button" class="search-folder-heading" :aria-expanded="expandedGroups.has(group.key)" @click="toggleGroup(group.key)">
        <span class="folder-chevron" aria-hidden="true">{{ expandedGroups.has(group.key) ? '▾' : '▸' }}</span>
        <span class="folder-title"><strong>{{ group.name }}</strong><span v-if="group.path" class="folder-path">{{ group.path }}</span></span>
        <span class="folder-counts"><span>{{ group.apps ? `${group.apps} 个应用 · ` : '' }}{{ group.files }} 个匹配文件</span><span v-if="group.files">{{ group.unknownFiles ? '已知文件合计' : '匹配文件合计' }} {{ size(group.fileBytes) }}{{ group.unknownFiles ? ` · ${group.unknownFiles} 项大小未知` : '' }}</span></span>
      </button>
    <div v-if="expandedGroups.has(group.key)" class="search-results data-table readable-table">
      <div class="data-head"><span>名称、用途与位置</span><span>类型</span><span>占用空间</span><span>操作</span></div>
      <article v-for="item in group.items.slice(0, groupLimits[group.key] || 50)" :key="item.id" class="search-result data-row">
        <div class="data-cell"><strong v-if="item.kind === 'software'" class="data-title">{{ item.name }}</strong><LocalExplainButton v-else class="data-title" :path="item.path" :label="item.name" as-title /><span v-if="item.kind === 'software'" class="data-subtitle" :title="purposeText(item)">{{ purposeText(item) }}</span><span v-if="item.path" class="data-path">{{ item.path }}</span></div>
        <span class="data-cell data-ellipsis">{{ item.kind === 'software' ? (item.purposeLabel === '软件' ? '应用' : item.purposeLabel || '应用') : item.contentLabel || '文件' }}</span>
        <div class="data-cell search-size" :title="item.sizeScope === 'executable-only' ? '仅统计到启动文件，完整应用大小尚未确认' : ''"><strong class="data-size">{{ size(item.bytes) }}</strong><span v-if="sizeNote(item)" class="data-subtitle">{{ sizeNote(item) }}</span></div>
        <div class="actions data-actions"><FileActionMenu :context="item.name"><el-button size="small" @click="locate(item)">位置</el-button><LocalExplainButton v-if="item.path" :path="item.path" label="识别" /><ApplicationUninstallButton v-if="item.kind === 'software'" :name="item.name" :reference="{ source: 'search', id: item.id }" /><el-button v-else-if="item.canDelete" size="small" type="danger" plain :disabled="busy || !!deleting" :loading="deleting === item.id" @click="remove(item)">{{ FILE_TRASH_LABEL }}</el-button><el-button v-else-if="item.managementAction === 'daily-cleanup'" size="small" :disabled="busy" @click="emit('daily-cleanup')">日常清理</el-button><template v-else><el-button size="small" type="danger" plain disabled :title="item.reason || '先确认用途'">{{ FILE_TRASH_LABEL }}</el-button><span class="data-action-note" :title="item.reason">{{ item.actionLabel || '先确认用途' }}</span></template></FileActionMenu></div>
      </article>
    </div>
      <el-button v-if="expandedGroups.has(group.key) && group.items.length > (groupLimits[group.key] || 50)" class="group-more" size="small" @click="groupLimits[group.key] = (groupLimits[group.key] || 50) + 50">展开更多（剩余 {{ group.items.length - (groupLimits[group.key] || 50) }} 项）</el-button>
    </section>
    <div v-if="!result && !busy" class="workspace-empty"><p>输入名称或完整路径，点击“搜索”查看应用和文件。</p></div>
    <el-empty v-else-if="result && !busy && !filtered.length" class="workspace-empty" :image-size="80" description="当前条件下没有结果，可降低最小大小、切换磁盘或输入完整路径" />
    <el-pagination v-if="result?.paged && result.total > 50" :current-page="page" :page-size="50" :total="result.total" :disabled="pageLoading" layout="prev, pager, next" role="navigation" aria-label="搜索结果分页" @current-change="loadSearchPage" />
    <el-pagination v-else-if="!result?.paged && groups.length > groupsPerPage" v-model:current-page="page" :page-size="groupsPerPage" :total="groups.length" layout="prev, pager, next" role="navigation" aria-label="文件夹分组分页" />
    <p v-if="groups.length" class="grouping-note">{{ result?.paged ? '本页' : '共' }} {{ groups.length }} 组、{{ groups.reduce((sum, group) => sum + group.items.length, 0) }} 个匹配项目</p>
    </section>
  </main>
</template>
<style scoped>
.search-information{display:flex;align-items:baseline;flex-wrap:wrap;gap:6px 18px;margin:4px 0 10px;color:#607890;font-size:12px;line-height:1.7}.search-status{font-size:13px}.search-details{margin-left:auto;min-width:0}.search-details summary{padding:2px 0;white-space:normal}.search-details summary.partial-summary{color:#99691f}.search-details[open]{flex-basis:100%;margin-left:0}.search-details-body{margin-top:7px;padding:10px 14px;border:1px solid #dce6ef;border-radius:8px;background:#fff}.search-details-body p{margin:4px 0;font-size:12px}.search-details-body .notice{margin-bottom:7px;padding:8px 10px}.search-details summary:focus-visible{outline:3px solid #86c5ea;outline-offset:2px}@media(max-width:720px){.search-information{gap:4px 12px}.search-details{margin-left:0}}
.search-folder-group{margin:16px 0;border:1px solid var(--line);border-radius:6px;overflow:hidden;background:#fff}.search-folder-heading{width:100%;display:flex;align-items:center;gap:12px;border:0;padding:13px 16px;background:var(--panel-2);color:var(--text);font:inherit;text-align:left;cursor:pointer}.search-folder-heading:hover{background:var(--accent-soft)}.search-folder-heading:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}.folder-chevron{flex:0 0 14px}.folder-title{flex:1;min-width:0;display:grid;gap:4px}.folder-title strong{font-size:14px;overflow-wrap:anywhere}.folder-path{font-size:12px;color:var(--muted);overflow-wrap:anywhere}.folder-counts{display:grid;gap:4px;font-size:12px;text-align:right;flex-shrink:0}.grouping-note{font-size:12px;line-height:1.6}.group-more{margin:12px 16px}.search-folder-group .search-results{border:0;border-radius:0}@media(max-width:720px){.search-folder-heading{flex-wrap:wrap}.folder-counts{flex-basis:100%;padding-left:26px;text-align:left}}
.size-options{display:flex;align-items:center;flex-wrap:wrap;gap:16px;margin-bottom:18px}.size-options label{display:flex;align-items:center;gap:8px;font-size:13px}.size-options .el-input-number{width:145px}.filters{flex-wrap:wrap}.filters small,.scope-note{font-size:12px;color:#607890}.scope-note{overflow-wrap:anywhere}summary{font-size:12px;color:#3974a1;cursor:pointer}
form,.filters{display:flex;align-items:center;gap:10px;margin-bottom:14px}form .el-input{flex:1;min-width:0}.el-select{width:150px;flex-shrink:0}.search-results{--data-columns:minmax(320px,1fr) 120px 120px 214px;--data-min-width:860px}.actions.data-actions{justify-content:flex-start;flex-wrap:wrap}p{font-size:13px;color:#607890;line-height:1.65}.notice{background:#fff5dc;padding:12px;border-radius:8px}@media(max-width:720px){form{flex-wrap:wrap}form .el-input{flex-basis:100%}}
</style>
