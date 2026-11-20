<script setup>
import { locatePath } from '../utils/file-actions.mjs'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import LocalExplainButton from '../components/LocalExplainButton.vue'
import FileActionMenu from '../components/FileActionMenu.vue'
import ScanProgress from '../components/ScanProgress.vue'
import SpaceMap from '../components/SpaceMap.vue'
import { measuredPercent } from '../utils/scan-percent.mjs'
import { scanRoot } from '../utils/scan-root.mjs'
import { formatBytes } from '../utils/space-summary.mjs'
import { collectSpaceRoots, createSpaceReport } from '../utils/space-report.mjs'
const props = defineProps({ drive: String, capacitySnapshot: { type: Object, default: null } })
const emit = defineEmits(['feature', 'capacity-done', 'busy-change', 'scope-change'])
const scanScope = ref(scanAnchor(props.capacitySnapshot?.root))
function scanAnchor(saved) { return saved || scanRoot(props.drive) }
const busy = ref(false)
const capacityStale = ref(false)
const stopping = ref(false)
const progress = ref({})
const scanId = ref('')
const selectedDirectory = ref(null)
const folderHistory = ref([])
const CAPACITY_PAGE_SIZE = 30
const capacityPage = ref(1), capacityPageRows = ref(null)
function resetCapacityPage() { capacityPage.value = 1; capacityPageRows.value = null }
watch(() => props.capacitySnapshot?.capacityToken, () => { selectedDirectory.value = null; folderHistory.value = []; resetCapacityPage() }, { immediate: true })
const exporting = ref(false)
watch(() => exporting.value, value => emit('busy-change', value), { immediate: true })
watch(() => props.drive, () => { scanScope.value = scanRoot(props.drive) })
watch(scanScope, () => { selectedDirectory.value = null; resetCapacityPage(); emit('scope-change', props.drive) })
const api = window.trashVoidAPI
let requestRevision = 0
const stopFileChanges = api?.onFilesChanged?.(() => {
  if (busy.value || props.capacitySnapshot) capacityStale.value = true
  if (busy.value) {
    requestRevision++
    if (scanId.value) Promise.resolve(api?.cancelCapacity?.(scanId.value)).catch(() => {})
    scanId.value = ''; busy.value = false; stopping.value = false; progress.value = {}
    selectedDirectory.value = null; resetCapacityPage()
  }
})
const capacityRows = computed(() => selectedDirectory.value?.children || props.capacitySnapshot?.roots || [])
const capacityTotal = computed(() => selectedDirectory.value
  ? selectedDirectory.value.total ?? capacityRows.value.length
  : props.capacitySnapshot?.rootCount ?? capacityRows.value.length)
const visibleCapacityRows = computed(() => capacityPageRows.value || capacityRows.value.slice((capacityPage.value - 1) * CAPACITY_PAGE_SIZE, capacityPage.value * CAPACITY_PAGE_SIZE))
const selectedSpacePath = ref('')
const directoryList = ref(null)
const driveUsage = computed(() => {
  const used = props.capacitySnapshot?.drive?.usedBytes, free = props.capacitySnapshot?.drive?.freeBytes
  return Number.isFinite(used) && used >= 0 && Number.isFinite(free) && free >= 0 && used + free > 0 ? used / (used + free) * 100 : null
})
watch(visibleCapacityRows, () => { selectedSpacePath.value = '' })
async function selectSpaceItem(item) {
  if (busy.value) return
  if (item.kind === 'folder' || item.hasChildren || item.children?.length) return openSpaceDirectory(item)
  selectedSpacePath.value = item.path
  await nextTick()
  const row = [...(directoryList.value?.querySelectorAll('[data-space-path]') || [])].find(row => row.dataset.spacePath === item.path)
  row?.scrollIntoView({ block: 'nearest' })
}
const progressPercent = ref(null)
const stopProgress = api?.onCapacityProgress?.(value => {
  if (value.scanId !== scanId.value) return
  progress.value = { ...value, ...(stopping.value ? { phase: '正在停止统计' } : {}) }
  progressPercent.value = measuredPercent(value)
})
async function startCapacity() {
  if (busy.value || exporting.value) return
  if (!api?.scanCapacity) return ElMessage.info('请在桌面版统计磁盘容量。')
  capacityStale.value = false
  busy.value = true; stopping.value = false; progressPercent.value = null; progress.value = { bytes: 0, files: 0, directories: 0, unreadable: 0 }
  const revision = ++requestRevision, drive = props.drive
  scanId.value = crypto.randomUUID()
  selectedDirectory.value = null; resetCapacityPage()
  try {
    const result = await api.scanCapacity(drive, scanId.value, { root: scanScope.value.trim() })
    if (revision !== requestRevision || drive !== props.drive) return
    emit('capacity-done', result)
  } catch (error) { if (revision === requestRevision) ElMessage.error(error.message || '统计未完成，请重试。') }
  finally { if (revision === requestRevision) { busy.value = false; stopping.value = false; scanId.value = '' } }
}
function stopCapacity() {
  if (scanId.value) {
    stopping.value = true; progress.value = { ...progress.value, phase: '正在停止统计' }
    Promise.resolve(api?.cancelCapacity?.(scanId.value)).catch(() => { stopping.value = false; ElMessage.error('停止请求未送达，请重试。') })
  }
}
async function openCapacityDirectory(item) {
  if (busy.value || (!item?.hasChildren && !item?.children?.length)) return
  if (item.children?.length) {
    selectedDirectory.value = item
    resetCapacityPage()
    return
  }
  if (!api?.getCapacityChildren || !props.capacitySnapshot?.capacityToken) return ElMessage.info('当前统计没有可继续展开的目录。')
  progress.value = { phase: '正在展开目录' }
  busy.value = true
  const revision = ++requestRevision, drive = props.drive, token = props.capacitySnapshot.capacityToken
  try {
    const result = await api.getCapacityChildren(token, item.path)
    if (revision !== requestRevision || drive !== props.drive || token !== props.capacitySnapshot?.capacityToken) return
    selectedDirectory.value = { ...item, children: result.children || [], total: result.total ?? result.children?.length ?? 0, hasChildren: true }
    resetCapacityPage()
  } catch (error) { if (revision === requestRevision) ElMessage.error(error.message || '目录展开失败，请重新统计。') }
  finally { if (revision === requestRevision) busy.value = false }
}
async function openSpaceDirectory(item) {
  if (busy.value) return
  const previous = { directory: selectedDirectory.value, page: capacityPage.value, rows: capacityPageRows.value }
  if (!item.hasChildren && !item.children?.length) {
    selectedDirectory.value = { ...item, children: [], total: 0 }; resetCapacityPage()
  } else await openCapacityDirectory(item)
  if (selectedDirectory.value !== previous.directory && selectedDirectory.value?.path === item.path) folderHistory.value.push(previous)
}
function returnToRoot() {
  if (busy.value) return
  folderHistory.value = []; selectedDirectory.value = null; resetCapacityPage()
}
function returnToParent() {
  if (busy.value) return
  const previous = folderHistory.value.pop()
  if (!previous) return returnToRoot()
  selectedDirectory.value = previous.directory; capacityPage.value = previous.page; capacityPageRows.value = previous.rows
}
watch(selectedDirectory, value => { if (!value) folderHistory.value = [] })
const breadcrumbs = computed(() => [...folderHistory.value.map(entry => entry.directory).filter(Boolean), ...(selectedDirectory.value ? [selectedDirectory.value] : [])])
const rootLabel = computed(() => {
  const root = String(props.capacitySnapshot?.root || props.drive || '').replace(/[\\/]+$/, '')
  return root.toLowerCase() === String(props.drive || '').toLowerCase() ? props.drive : root.split(/[\\/]/).filter(Boolean).at(-1) || props.drive
})
function goToBreadcrumb(index) {
  const steps = breadcrumbs.value.length - 1 - index
  for (let i = 0; i < steps; i++) returnToParent()
}
function spaceColor(item) {
  const rows = visibleCapacityRows.value.filter(row => Number.isFinite(Number(row.bytes)) && Number(row.bytes) > 0).slice().sort((a, b) => b.bytes - a.bytes)
  return ['#002fa7', '#476dc2', '#7895d3', '#a7bce6', '#b8c9e9', '#cedaf0'][rows.findIndex(row => row.path === item.path)] || '#e6ecf7'
}

async function changeCapacityPage(value) {
  if (busy.value || !Number.isSafeInteger(value) || value < 1 || (value - 1) * CAPACITY_PAGE_SIZE >= capacityTotal.value) return
  const offset = (value - 1) * CAPACITY_PAGE_SIZE
  const expected = Math.min(CAPACITY_PAGE_SIZE, capacityTotal.value - offset)
  if (offset + expected <= capacityRows.value.length) { capacityPageRows.value = null; capacityPage.value = value; return }
  const token = props.capacitySnapshot?.capacityToken
  const target = selectedDirectory.value?.path || props.capacitySnapshot?.root
  if (!token || !target || !api?.getCapacityChildren) return ElMessage.warning('这页结果暂时无法读取，请重新统计。')
  const revision = ++requestRevision
  const total = capacityTotal.value
  busy.value = true; progress.value = { phase: '正在读取目录' }
  try {
    const result = await api.getCapacityChildren(token, target, offset, CAPACITY_PAGE_SIZE)
    if (revision !== requestRevision || token !== props.capacitySnapshot?.capacityToken || target !== (selectedDirectory.value?.path || props.capacitySnapshot?.root)) return
    if (result.total !== total || !Array.isArray(result.children) || result.children.length !== expected) throw Error('目录结果已变化，请重新统计。')
    capacityPageRows.value = result.children; capacityPage.value = value
  } catch (error) { if (revision === requestRevision) ElMessage.error(error.message || '目录读取失败，请重试。') }
  finally { if (revision === requestRevision) busy.value = false }
}
onBeforeUnmount(() => { requestRevision++; stopCapacity(); stopProgress?.(); stopFileChanges?.(); emit('busy-change', false) })
async function exportSpaceReport() {
  if (exporting.value || busy.value) return
  const snapshot = props.capacitySnapshot
  if (!snapshot) return ElMessage.info('请先选择范围并完成空间统计，再导出报告。')
  const drive = props.drive, revision = requestRevision
  const assertCurrent = () => {
    if (revision !== requestRevision || drive !== props.drive || snapshot !== props.capacitySnapshot) throw Error('统计结果已变化，请重新导出。')
  }
  exporting.value = true
  try {
    let includePaths = false
    try {
      await ElMessageBox.confirm('报告不会自动发送。隐藏路径后，文件名和应用名仍可能包含个人信息；分享给 AI 前请先检查。', '导出供 AI 分析的报告', {
        confirmButtonText: '隐藏路径导出', cancelButtonText: '包含完整路径导出', distinguishCancelAndClose: true, type: 'warning'
      })
    } catch (action) { if (action === 'cancel') includePaths = true; else return }
    assertCurrent()
    const roots = await collectSpaceRoots(snapshot, api?.getCapacityChildren, assertCurrent)
    assertCurrent()
    const report = createSpaceReport(snapshot, { roots, includePaths })
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url; link.download = `TrashVoid-空间分析-${String(drive || '磁盘').replace(/[^a-zA-Z0-9\u4e00-\u9fff-]/g, '')}.json`
    link.click(); URL.revokeObjectURL(url)
    ElMessage.success('空间分析报告已导出，请检查后再分享。')
  } catch (error) { ElMessage.error(error.message || '报告未能导出，请重试。') }
  finally { exporting.value = false }
}
function locate(item) { return locatePath(item.path) }
</script>
<template>
  <main class="space-page workspace-page">
    <section class="workspace-panel">
      <header class="workspace-heading"><h1>空间</h1><span v-if="capacitySnapshot" class="space-scope" :title="capacitySnapshot.root">{{ capacitySnapshot.root }}</span></header>
    <section class="capacity-panel" aria-label="所选范围容量统计">
      <div v-if="busy">
        <ScanProgress playable :percentage="progressPercent" :label="progress.phase || '正在读取文件信息'" :detail="progress.files != null ? `已检查 ${Number(progress.files || 0).toLocaleString()} 个文件、${Number(progress.directories || 0).toLocaleString()} 个目录${progress.bytes == null ? '' : ` · 已统计 ${formatBytes(progress.bytes)}`}${progress.unreadable ? ` · ${progress.unreadable} 个位置无法读取` : ''}` : ''" />
        <ol v-if="progress.topDirectories && progress.topDirectories.length" class="live-top" aria-label="正在统计的主要目录">
          <li v-for="row in progress.topDirectories" :key="row.path">
            <span class="live-name">{{ row.name }}</span>
            <span class="live-bytes">{{ formatBytes(row.bytes) }}</span>
          </li>
        </ol>
        <el-button v-if="scanId" size="small" :disabled="stopping" @click="stopCapacity">{{ stopping ? '正在停止…' : '停止统计' }}</el-button>
      </div>
      <template v-else-if="capacitySnapshot">
        <p v-if="capacitySnapshot.stopReason" class="space-note">{{ capacitySnapshot.stopReason }}</p>

        <div class="capacity-status"><span :class="{ 'status-note': capacitySnapshot.cancelled || capacitySnapshot.partial }">{{ capacitySnapshot.cancelled ? '已停止，只显示部分结果' : capacitySnapshot.partial ? '统计不完整，只显示已读到的内容' : '统计完成' }}</span><span>已检查 {{ Number(capacitySnapshot.files).toLocaleString() }} 个文件</span><span v-if="capacitySnapshot.unreadable">{{ capacitySnapshot.unreadable }} 处没能读取</span></div>
        <p class="space-note">所选范围文件大小合计 {{ formatBytes(capacitySnapshot.bytes || 0) }}。目录按文件大小统计，不等于实际占用。<span v-if="capacitySnapshot.wholeDrive">左侧容量条才是 Windows 的已用与剩余。</span></p>


      </template>
      <p v-else-if="!busy" class="space-note">选好范围后点击“开始统计”。进入页面不会自动扫描，只读取文件属性。</p>
    </section>
      <div class="space-workbench">
        <aside class="space-map-panel">
          <div v-if="capacitySnapshot" class="drive-capacity" aria-label="Windows 磁盘容量">
            <div class="drive-capacity-heading"><strong>{{ drive }} 磁盘</strong><span v-if="Number.isFinite(capacitySnapshot.drive?.freeBytes)">剩余 {{ formatBytes(capacitySnapshot.drive.freeBytes) }}</span></div>
            <div v-if="driveUsage !== null" class="drive-capacity-track" role="meter" aria-label="Windows 已用空间比例" :aria-valuenow="Math.round(driveUsage)" aria-valuemin="0" aria-valuemax="100"><i :style="{ width: driveUsage + '%' }"></i></div>
            <span v-if="Number.isFinite(capacitySnapshot.drive?.usedBytes)" class="drive-capacity-used">Windows 已用 {{ formatBytes(capacitySnapshot.drive.usedBytes) }}</span>
          </div>
          <SpaceMap :rows="visibleCapacityRows" :ready="!!capacitySnapshot" :busy="busy" @select="selectSpaceItem" />
          <div class="space-map-actions"><el-button type="primary" :disabled="busy || exporting" @click="startCapacity">{{ capacitySnapshot ? '重新统计' : '开始统计' }}</el-button></div>
          <p class="space-measure-note">按文件大小看分布，不代表能释放的空间。</p>

        </aside>
        <section class="space-files-panel" aria-label="空间文件浏览">
          <header class="space-browser-toolbar"><h2>{{ selectedDirectory?.name || '文件与目录' }}</h2><div class="space-nearby-tools">
            <el-button :disabled="busy" data-guide="duplicates" @click="$emit('feature', 'duplicates')">重复文件</el-button>
            <el-button :disabled="busy" data-guide="large" @click="$emit('feature', 'large')">大文件</el-button>
          </div></header>
          <nav v-if="capacitySnapshot" class="space-breadcrumbs" aria-label="当前目录路径"><button type="button" :disabled="busy" :title="capacitySnapshot.root" @click="returnToRoot">{{ rootLabel }}</button><template v-for="(entry, index) in breadcrumbs" :key="entry.path"><span aria-hidden="true">›</span><button type="button" :disabled="busy" :title="entry.path" :aria-current="index === breadcrumbs.length - 1 ? 'location' : undefined" @click="goToBreadcrumb(index)">{{ entry.name }}</button></template></nav>
          <template v-if="capacitySnapshot">
      <div class="directory-browser">

      <div class="directory-content">

      <p v-if="selectedDirectory" class="data-subtitle">文件夹在前，文件按大小排序。硬链接可能与其他位置共享空间。</p>
      <div ref="directoryList" class="directory-list data-table readable-table" tabindex="0" role="region" aria-label="目录文件清单">
        <div class="data-head"><span>名称与位置</span><span>内容统计</span><span>文件大小</span><span>操作</span></div>
        <article v-for="item in visibleCapacityRows" :key="item.path" class="space-row data-row" :class="{ selected: selectedSpacePath === item.path }" :data-space-path="item.path">
          <div class="space-description data-cell"><i class="space-color" :style="{ background: spaceColor(item) }" aria-hidden="true"></i><button class="space-item-open data-title" type="button" :disabled="busy" @click="selectSpaceItem(item)">{{ item.name }}</button><span class="data-path">{{ item.path }}</span></div>
          <div class="data-cell"><span>{{ item.kind === 'folder' || !item.kind && (item.children?.length || item.hasChildren) ? '文件夹' : '文件' }}</span><span class="data-subtitle">{{ item.files == null ? '文件数未知' : Number(item.files).toLocaleString() + ' 个文件' }}</span><span v-if="item.sharedContent" class="data-subtitle">与其他位置可能共用空间</span><span v-if="item.unreadable" class="data-subtitle">{{ item.unreadable }} 处未读到</span></div>
          <strong class="data-cell data-size"><span class="directory-field-label">大小：</span>{{ item.unreadable && !item.files ? '无法读取' : `${item.unreadable ? '至少 ' : ''}${formatBytes(item.bytes)}` }}</strong>
          <div class="space-actions data-actions"><FileActionMenu :context="item.name"><LocalExplainButton :path="item.path" :disabled="busy" /><el-button size="small" @click="locate(item)">位置</el-button></FileActionMenu></div>
        </article>
        <p v-if="!visibleCapacityRows.length" class="data-empty">这个目录没有可显示的项目。</p>
      </div>
      <nav v-if="capacityTotal > CAPACITY_PAGE_SIZE" class="capacity-pagination" aria-label="目录结果分页">
        <el-pagination :current-page="capacityPage" :page-size="CAPACITY_PAGE_SIZE" :total="capacityTotal" :disabled="busy" :pager-count="5" small layout="prev, pager, next" @current-change="changeCapacityPage" />
        <span>共 {{ capacityTotal.toLocaleString() }} 项</span>
        <span class="visually-hidden" aria-live="polite">第 {{ capacityPage }} 页</span>
      </nav>
      </div></div>
          </template>
    <div v-else-if="!busy" class="space-empty workspace-empty"><h2>{{ capacityStale ? '统计结果已失效' : '还没有容量统计' }}</h2><p>{{ capacityStale ? '文件已经变化，请重新统计。' : '选择文件夹或磁盘范围，再点击“开始统计”。' }}</p></div>
          <footer class="space-browser-footer"><span v-if="capacitySnapshot">本次找到的文件共 {{ formatBytes(capacitySnapshot.bytes) }}</span><el-button :loading="exporting" :disabled="busy || exporting" @click="exportSpaceReport">导出分析报告</el-button></footer>
        </section>
      </div>
    </section>
  </main>
</template>
<style scoped>
.directory-browser{display:grid;grid-template-columns:minmax(170px,220px) minmax(0,1fr);margin-top:14px;min-height:360px}.directory-content{min-width:0;padding-left:18px}.directory-content h2{margin:2px 0 12px;font-size:15px}.directory-list{--data-min-width:0!important;--data-columns:minmax(200px,1fr) 110px 110px 100px!important}@media(max-width:700px){.directory-browser{grid-template-columns:minmax(125px,34%) minmax(0,1fr)}.directory-content{padding-left:10px}}
.space-toolbar,.capacity-overview,.capacity-status{display:flex;align-items:center;flex-wrap:wrap;gap:8px 16px}
.space-toolbar{gap:6px}.space-toolbar :deep(.el-button+.el-button){margin-left:0}
.space-page .workspace-heading{margin-bottom:10px}.space-page .page-actions{margin:0 0 var(--page-block-gap)}
.capacity-panel{padding:0 0 14px;margin:0;border-bottom:1px solid var(--line)}
.capacity-overview{gap:8px 28px;color:var(--muted);font-size:12px;line-height:1.7}.capacity-overview strong{margin-left:5px;color:var(--text);font-size:16px;font-weight:600;font-variant-numeric:tabular-nums}
.capacity-status{margin-top:6px;font-size:12px;line-height:1.6;color:var(--muted)}

.capacity-panel>div[role="status"] p{margin:6px 0;font-size:12px}.capacity-panel>p{margin:0;font-size:12px;line-height:1.7}
.live-top{list-style:none;margin:10px 0 0;padding:0;display:grid;gap:4px;max-width:520px}
.live-top li{display:flex;align-items:baseline;justify-content:space-between;gap:16px;padding-bottom:4px;border-bottom:1px dotted var(--line);font-size:12px;line-height:1.6;color:var(--muted)}
.live-top .live-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.live-top .live-bytes{color:var(--text);font-variant-numeric:tabular-nums;white-space:nowrap}
.visually-hidden{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
.directory-list{--data-columns:minmax(320px,1fr) 140px 135px 164px;--data-min-width:840px}
.directory-field-label{display:none;font-weight:400}
.capacity-pagination{display:flex;align-items:center;flex-wrap:wrap;gap:8px 14px;padding:12px 0;color:var(--muted);font-size:12px}
.space-row.data-row{display:grid;align-items:start;gap:10px 16px;padding:14px 16px;border-top:1px solid var(--line);border-bottom:0}
.space-actions.data-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding-top:0}
.space-actions.data-actions :deep(.el-button+.el-button){margin-left:0}
.directory-list .space-actions.data-actions{flex-direction:row;flex-wrap:wrap;gap:8px 6px}
@media(max-width:900px){.directory-list{--data-min-width:0}.directory-list .data-head{display:none}.directory-list .space-row.data-row{grid-template-columns:minmax(0,1fr) auto;gap:7px 12px}.directory-list .space-description,.directory-list .space-actions{grid-column:1 / -1}.directory-list .data-size{grid-column:2;grid-row:2}.directory-field-label{display:inline}}
@media(max-width:700px){.workspace-heading{align-items:flex-start}.space-toolbar{justify-content:flex-start}.capacity-overview{gap:5px 16px}}
</style>

<style scoped>
.space-scope{font-size:12px;color:var(--muted);overflow-wrap:anywhere;max-width:60%}.capacity-panel{border-bottom:0;padding:0}.capacity-status{margin-top:0}.space-workbench{display:grid;grid-template-columns:minmax(260px,30%) minmax(0,1fr);gap:38px;align-items:start;margin-top:18px}.space-map-panel{min-width:0;padding:10px 4px 0}.drive-capacity{margin-bottom:28px}.drive-capacity-heading{display:flex;justify-content:space-between;gap:10px;align-items:center;font-size:12px}.drive-capacity-heading strong{font-weight:600}.drive-capacity-heading span,.drive-capacity-used{font-size:11px;color:var(--muted)}.drive-capacity-track{height:7px;margin:12px 0 7px;background:var(--panel-2);border-radius:5px;overflow:hidden}.drive-capacity-track i{display:block;height:100%;background:var(--accent);border-radius:5px}.space-map-actions{display:flex;justify-content:center;margin:24px 0 12px}.space-map-actions :deep(.el-button){min-width:150px}.space-measure-note{text-align:center;color:var(--muted);font-size:11px;line-height:1.7;margin:0 0 12px}.space-files-panel{display:flex;flex-direction:column;min-width:0}.space-browser-toolbar{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding:6px 0 18px;border-bottom:1px solid var(--line)}.space-browser-toolbar h2{margin:0;font-size:16px;font-weight:600;overflow-wrap:anywhere}.space-nearby-tools{display:flex;gap:8px;flex-wrap:wrap}.space-nearby-tools :deep(.el-button+.el-button){margin-left:0}.space-workbench .directory-browser{grid-template-columns:minmax(0,1fr);border-top:0;padding-top:18px;margin-top:0;min-height:280px;height:calc(100dvh - 285px)}.space-workbench .directory-content{display:flex;flex-direction:column;min-height:0;min-width:0;padding-left:0}.space-workbench .directory-list{min-height:0;overflow-y:auto;scrollbar-gutter:stable;overscroll-behavior:contain;--data-columns:minmax(120px,1fr) 78px 80px 88px!important}.space-workbench .directory-list .data-head{position:sticky;top:0;z-index:2;background:var(--panel-2)}.directory-list:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.capacity-pagination{flex-shrink:0}.space-item-open{border:0;padding:0;background:none;color:var(--text);font:inherit;font-size:13px;font-weight:600;text-align:left;cursor:pointer;overflow-wrap:anywhere}.space-item-open:hover{color:var(--accent)}.space-item-open:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.space-row.selected{background:var(--accent-soft)}.space-browser-footer{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding:16px 0;border-top:1px solid var(--line);font-size:12px;color:var(--muted)}.space-files-panel>.space-empty{min-height:360px}
@media(max-width:1100px){.space-workbench{grid-template-columns:minmax(230px,30%) minmax(0,1fr);gap:22px}.space-workbench .directory-browser{grid-template-columns:1fr}.space-workbench .directory-content{padding:12px 0 0}.space-workbench .directory-list{--data-columns:minmax(120px,1fr) 70px 75px 88px!important}}
@media(max-width:850px){.space-workbench{grid-template-columns:1fr;gap:22px}.space-map-panel{max-width:380px;margin:auto;width:100%}.space-workbench .directory-browser{height:55dvh}.space-scope{max-width:100%}.space-browser-footer{padding-bottom:8px}}
</style>

<style scoped>
.space-breadcrumbs{display:flex;align-items:center;flex-wrap:wrap;gap:5px;padding:14px 0 10px;min-width:0}.space-breadcrumbs button{padding:6px 9px;border:0;border-radius:6px;background:none;color:var(--accent);font:inherit;font-size:12px;cursor:pointer;overflow-wrap:anywhere;min-width:0}.space-breadcrumbs button:hover{background:var(--accent-soft)}.space-breadcrumbs button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.space-breadcrumbs button[aria-current]{color:var(--text);font-weight:600}.space-breadcrumbs>span{color:var(--muted)}.space-description{position:relative;padding-left:17px}.space-color{position:absolute;left:0;top:7px;width:7px;height:7px;border-radius:3px}.space-workbench .directory-browser{height:calc(100dvh - 335px);padding-top:6px}.space-map-actions{margin-top:30px}
.space-map-panel{display:flex;flex-direction:column;min-height:calc(100dvh - 155px)}
.space-map-panel :deep(.space-map){flex:1;display:flex;flex-direction:column;justify-content:space-between;gap:22px}
.space-map-panel :deep(.map-canvas){flex-shrink:0}
@media(max-width:850px),(max-height:740px){.space-map-panel{min-height:0;display:block}.space-map-panel :deep(.space-map){display:block}.space-map-panel :deep(.map-heading){margin-bottom:20px}.space-map-panel :deep(.map-canvas){margin:16px auto 24px}}
</style>
