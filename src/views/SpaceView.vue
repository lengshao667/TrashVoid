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
  const reuse = !props.capacitySnapshot && !capacityStale.value
  capacityStale.value = false
  busy.value = true; stopping.value = false; progressPercent.value = null; progress.value = { bytes: 0, files: 0, directories: 0, unreadable: 0 }
  const revision = ++requestRevision, drive = props.drive
  scanId.value = crypto.randomUUID()
  selectedDirectory.value = null; resetCapacityPage()
  try {
    const result = await api.scanCapacity(drive, scanId.value, { root: scanScope.value.trim(), reuse })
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
const pageBytesTotal = computed(() => visibleCapacityRows.value.reduce((sum, row) => sum + Math.max(0, Number(row.bytes) || 0), 0))
function spacePercent(item) {
  const bytes = Number(item?.bytes)
  if (!pageBytesTotal.value || !Number.isFinite(bytes) || bytes <= 0) return 0
  return Math.min(100, bytes / pageBytesTotal.value * 100)
}
function spaceColor(item) {
  const rows = visibleCapacityRows.value.filter(row => Number.isFinite(Number(row.bytes)) && Number(row.bytes) > 0).slice().sort((a, b) => b.bytes - a.bytes)
  return ['#002fa7', '#2e5fd1', '#5a87e8', '#84a8f2', '#abc4f7', '#c5d6f9'][rows.findIndex(row => row.path === item.path)] || '#dce6fb'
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
      <header class="workspace-heading">
        <div class="space-heading-left">
          <h1>空间</h1>
          <span v-if="capacitySnapshot" class="space-browser-footer">本次找到的文件共 {{ formatBytes(capacitySnapshot.bytes) }}</span>
        </div>
        <div class="space-nearby-tools">
          <el-button :disabled="busy" data-guide="duplicates" @click="$emit('feature', 'duplicates')">重复文件</el-button>
          <el-button :disabled="busy" data-guide="large" @click="$emit('feature', 'large')">大文件</el-button>
          <el-button :loading="exporting" :disabled="busy || exporting" @click="exportSpaceReport">导出分析报告</el-button>
        </div>
      </header>

      <!-- 单一统一主卡片：上方为占用图，中间仅以「名称与位置」表头分隔，下方为文件列表/空状态 -->
      <div class="space-workbench space-unified-card">
        <section class="space-map-panel" aria-label="空间占用分布">
          <div class="space-map-top">
            <div class="drive-capacity" :aria-label="capacitySnapshot ? 'Windows 磁盘容量' : undefined">
              <div class="drive-capacity-heading">
                <strong>{{ drive }} 磁盘</strong>
                <template v-if="capacitySnapshot">
                  <div v-if="driveUsage !== null" class="drive-capacity-track" role="meter" aria-label="Windows 已用空间比例" :aria-valuenow="Math.round(driveUsage)" aria-valuemin="0" aria-valuemax="100"><i :style="{ width: driveUsage + '%' }"></i></div>
                  <span v-if="Number.isFinite(capacitySnapshot.drive?.usedBytes)">Windows 已用 {{ formatBytes(capacitySnapshot.drive.usedBytes) }}</span>
                  <span v-if="Number.isFinite(capacitySnapshot.drive?.freeBytes)">剩余 {{ formatBytes(capacitySnapshot.drive.freeBytes) }}</span>
                </template>
                <span class="space-measure-note">按文件大小看分布，不代表能释放的空间。</span>
              </div>
            </div>
            <div class="space-map-actions"><el-button type="primary" :disabled="busy || exporting" @click="startCapacity">{{ capacitySnapshot ? '重新统计' : '开始统计' }}</el-button></div>
          </div>
          <SpaceMap :rows="visibleCapacityRows" :ready="!!capacitySnapshot" :busy="busy" @select="selectSpaceItem" />
          <div v-if="capacitySnapshot" class="space-nav-row">
            <h2 v-if="selectedDirectory" class="space-subdir-heading">{{ selectedDirectory.name }}</h2>
            <nav class="space-breadcrumbs" aria-label="当前目录路径"><button type="button" :disabled="busy" :title="capacitySnapshot.root" @click="returnToRoot">{{ rootLabel }}</button><template v-for="(entry, index) in breadcrumbs" :key="entry.path"><span aria-hidden="true">›</span><button type="button" :disabled="busy" :title="entry.path" :aria-current="index === breadcrumbs.length - 1 ? 'location' : undefined" @click="goToBreadcrumb(index)">{{ entry.name }}</button></template></nav>
          </div>
        </section>

        <section class="capacity-panel" :class="{ 'is-idle': !busy && !(capacitySnapshot && (capacitySnapshot.stopReason || capacitySnapshot.cancelled || capacitySnapshot.partial)) }" aria-label="所选范围容量统计">
          <div v-if="busy" class="capacity-busy-box">
            <ScanProgress playable :percentage="progressPercent" :label="progress.phase || '正在读取文件信息'" :detail="progress.files != null ? `已检查 ${Number(progress.files || 0).toLocaleString()} 个文件、${Number(progress.directories || 0).toLocaleString()} 个目录${progress.bytes == null ? '' : ` · 已统计 ${formatBytes(progress.bytes)}`}${progress.unreadable ? ` · ${progress.unreadable} 个位置无法读取` : ''}` : ''" />
            <ol v-if="progress.topDirectories && progress.topDirectories.length" class="live-top" aria-label="正在统计的主要目录">
              <li v-for="row in progress.topDirectories" :key="row.path">
                <span class="live-name">{{ row.name }}</span>
                <span class="live-bytes">{{ formatBytes(row.bytes) }}</span>
              </li>
            </ol>
            <el-button v-if="scanId" size="small" :disabled="stopping" @click="stopCapacity">{{ stopping ? '正在停止…' : '停止统计' }}</el-button>
          </div>
          <div v-else-if="capacitySnapshot && (capacitySnapshot.stopReason || capacitySnapshot.cancelled || capacitySnapshot.partial)" class="capacity-notice">
            <p v-if="capacitySnapshot.stopReason" class="space-note">{{ capacitySnapshot.stopReason }}</p>
            <div class="capacity-status"><span class="status-note">{{ capacitySnapshot.cancelled ? '已停止，只显示部分结果' : '统计不完整，只显示已读到的内容' }}</span><span v-if="capacitySnapshot.unreadable">{{ capacitySnapshot.unreadable }} 处没能读取</span></div>
          </div>
        </section>

        <section class="space-files-panel" aria-label="空间文件浏览">
          <template v-if="capacitySnapshot">
            <div class="directory-browser">
              <div class="directory-content">
                <p v-if="selectedDirectory" class="data-subtitle space-subdir-note">文件夹在前，文件按大小排序。硬链接可能与其他位置共享空间。</p>
                <div ref="directoryList" class="directory-list data-table readable-table" tabindex="0" role="region" aria-label="目录文件清单">
                  <div class="data-head"><span>名称与位置</span><span>文件大小</span><span>操作</span></div>
                  <div class="directory-rows">
                    <article v-for="item in visibleCapacityRows" :key="item.path" class="space-row data-row" :class="{ selected: selectedSpacePath === item.path }" :data-space-path="item.path">
                      <div class="space-description data-cell"><i class="space-color" :style="{ background: spaceColor(item) }" aria-hidden="true"></i><button class="space-item-open data-title" type="button" :title="item.name" :disabled="busy" @click="selectSpaceItem(item)">{{ item.name }}</button><span class="data-path" :title="item.path">{{ item.path }}</span><div v-if="spacePercent(item) > 0" class="space-row-share" aria-hidden="true"><span class="space-share-track"><i :style="{ width: Math.max(2, spacePercent(item)) + '%', background: spaceColor(item) }"></i></span><span class="space-share-pct">{{ spacePercent(item) >= 0.1 ? spacePercent(item).toFixed(1) + '%' : '<0.1%' }}</span></div></div>
                      <strong class="data-cell data-size">{{ item.unreadable && !item.files ? '无法读取' : `${item.unreadable ? '至少 ' : ''}${formatBytes(item.bytes)}` }}</strong>
                      <div class="space-actions data-actions"><FileActionMenu :context="item.name"><LocalExplainButton :path="item.path" :bytes="item.bytes" :bytes-partial="item.unreadable" :size-unknown="item.unreadable && !item.files" :disabled="busy" /><el-button size="small" @click="locate(item)">位置</el-button></FileActionMenu></div>
                    </article>
                    <p v-if="!visibleCapacityRows.length" class="data-empty">这个目录没有可显示的项目。</p>
                  </div>
                </div>
                <nav v-if="capacityTotal > CAPACITY_PAGE_SIZE" class="capacity-pagination" aria-label="目录结果分页">
                  <el-pagination :current-page="capacityPage" :page-size="CAPACITY_PAGE_SIZE" :total="capacityTotal" :disabled="busy" :pager-count="5" small layout="prev, pager, next" @current-change="changeCapacityPage" />
                  <span>共 {{ capacityTotal.toLocaleString() }} 项</span>
                  <span class="visually-hidden" aria-live="polite">第 {{ capacityPage }} 页</span>
                </nav>
              </div>
            </div>
          </template>
          <template v-else-if="!busy">
            <div class="space-divider-head data-head" aria-hidden="true"><span>名称与位置</span><span>文件大小</span><span>操作</span></div>
            <div class="space-empty workspace-empty">
              <h2>{{ capacityStale ? '统计结果已失效' : '还没有容量统计' }}</h2>
              <p>{{ capacityStale ? '文件已经变化，请重新统计。' : '点击上方“开始统计”，这里会展示文件夹大小排行与明细。' }}</p>
            </div>
          </template>
        </section>
      </div>
    </section>
  </main>
</template>
<style scoped>
.directory-browser{display:grid;grid-template-columns:minmax(170px,220px) minmax(0,1fr);margin-top:14px;min-height:360px}.directory-content{min-width:0;padding-left:18px}.directory-content h2{margin:2px 0 12px;font-size:15px}@media(max-width:700px){.directory-browser{grid-template-columns:minmax(125px,34%) minmax(0,1fr)}.directory-content{padding-left:10px}}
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


.capacity-pagination{display:flex;align-items:center;flex-wrap:wrap;gap:8px 14px;padding:12px 0;color:var(--muted);font-size:12px}
.space-row.data-row{display:grid;align-items:start;gap:10px 16px;padding:14px 16px;border-top:1px solid var(--line);border-bottom:0}
.space-actions.data-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding-top:0}
.space-actions.data-actions :deep(.el-button+.el-button){margin-left:0}
.directory-list .space-actions.data-actions{flex-direction:row;flex-wrap:wrap;gap:8px 6px}
@media(max-width:700px){.workspace-heading{align-items:flex-start}.space-toolbar{justify-content:flex-start}.capacity-overview{gap:5px 16px}}
.directory-list .data-size { white-space: nowrap; overflow-wrap: normal; }
.directory-list .space-item-open, .directory-list .space-description .data-path {
  display: block; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
@media (max-width: 540px) {
  .space-workbench .directory-list { --data-columns: minmax(0,1fr) 104px 66px; }
  .space-divider-head { grid-template-columns: minmax(0,1fr) 104px 66px; gap: 8px; padding-inline: 10px; }
  .directory-list .data-head, .directory-list .data-row { gap: 8px; padding-inline: 10px; }
}
</style>

<style scoped>
.space-page.workspace-page{--page-block:22px;height:100dvh;min-height:0;padding-bottom:16px;overflow:hidden}.space-page>.workspace-panel{display:flex;flex-direction:column;flex:1 1 auto;height:100%;min-height:0;overflow:hidden}.space-page .workspace-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;flex-shrink:0;min-height:34px;margin-bottom:8px}.space-heading-left{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;min-width:0}.space-browser-footer{font-size:12px;color:var(--muted);white-space:nowrap}.space-unified-card{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;gap:0;margin-top:4px;background:var(--panel);border:1px solid var(--line);border-radius:12px;overflow:hidden}.space-map-panel{flex-shrink:0;min-width:0;padding:12px 16px 10px;background:#fbfbfd;border:0;border-radius:0}.space-map-top{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:6px}.drive-capacity{flex:1 1 260px;min-width:0;margin-bottom:0}.drive-capacity-heading{display:flex;align-items:center;gap:8px 10px;flex-wrap:wrap;font-size:12px}.drive-capacity-heading strong{font-weight:600;color:var(--text)}.drive-capacity-heading span,.drive-capacity-used{font-size:11px;color:var(--muted)}.drive-capacity-track{width:120px;height:5px;margin:0;background:var(--panel-2);border-radius:4px;overflow:hidden;flex-shrink:0}.drive-capacity-track i{display:block;height:100%;background:var(--accent);border-radius:4px}.space-map-actions{display:flex;align-items:center;margin:0 0 0 auto}.space-map-actions :deep(.el-button){min-width:108px}.space-measure-note{margin:0;color:var(--muted);font-size:11px;line-height:1.4}.capacity-panel{flex-shrink:0;border-bottom:0;padding:0}.capacity-panel.is-idle{min-height:0;padding:0;margin:0}.capacity-busy-box,.capacity-notice{padding:10px 16px;border-top:1px solid var(--line);background:#ffffff}.capacity-status{margin-top:0}.space-row-share{grid-column:2;display:flex;align-items:center;gap:8px;margin-top:4px;max-width:260px}.space-share-track{flex:1;height:4px;background:var(--panel-2);border-radius:99px;overflow:hidden}.space-share-track i{display:block;height:100%;border-radius:99px}.space-share-pct{font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums;min-width:36px}.space-files-panel{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;min-width:0;background:#ffffff}.space-nav-row{display:flex;align-items:center;flex-wrap:wrap;gap:4px 10px;margin-top:6px}.space-subdir-heading{margin:0;font-size:13px;font-weight:600;color:var(--text);overflow-wrap:anywhere}.space-subdir-note{margin:0;padding:8px 16px 0;font-size:11.5px;color:var(--muted)}.space-divider-head{display:grid;flex-shrink:0;grid-template-columns:minmax(0,1fr) 116px 112px;gap:16px;padding:10px 16px;border-top:1px solid var(--line);border-bottom:1px solid var(--line);background:#f7f8fa;color:var(--tertiary);font-size:12px;font-weight:500}.space-empty.workspace-empty{flex:1 1 auto;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:200px;padding:24px;text-align:center;background:#ffffff;border:0;border-radius:0}.space-empty.workspace-empty h2{margin:0;font-size:16px;font-weight:600;color:var(--text)}.space-empty.workspace-empty p{margin:0;max-width:520px;font-size:13px;line-height:1.7;color:var(--muted)}.space-nearby-tools{display:flex;gap:8px;flex-wrap:wrap}.space-nearby-tools :deep(.el-button+.el-button){margin-left:0}.space-workbench .directory-browser{display:flex;flex-direction:column;flex:1 1 auto;border-top:0;padding-top:0;margin-top:0;min-height:0;height:auto}.space-workbench .directory-content{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;min-width:0;padding-left:0}.space-workbench .directory-list{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;overflow:hidden;border:0;border-radius:0;box-shadow:none;--data-min-width:0;--data-columns:minmax(0,1fr) 116px 112px}.space-workbench .directory-list .data-head{position:static;flex-shrink:0;padding:10px 16px;border-top:1px solid var(--line);border-bottom:1px solid var(--line);background:#f7f8fa}.directory-rows{flex:1 1 auto;min-height:0;overflow-y:auto;scrollbar-gutter:stable;overscroll-behavior:contain;background:#ffffff}.directory-list:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}.capacity-pagination{flex-shrink:0;padding:10px 16px;border-top:1px solid var(--line);background:#ffffff}.space-item-open{border:0;padding:0;background:none;color:var(--text);font:inherit;font-size:13px;font-weight:600;text-align:left;cursor:pointer;overflow-wrap:anywhere}.space-item-open:hover{color:var(--accent)}.space-item-open:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.space-row.selected{background:var(--accent-soft)}
@media(max-width:1100px){.space-workbench .directory-browser{display:flex;flex-direction:column}.space-workbench .directory-content{padding:0}.space-workbench .directory-list,.space-divider-head{--data-columns:minmax(0,1fr) 108px 86px;grid-template-columns:minmax(0,1fr) 108px 86px}}
@media(max-width:850px){.space-workbench .directory-browser{height:auto}}
</style>

<style scoped>
.space-breadcrumbs{display:flex;align-items:center;flex-wrap:wrap;gap:5px;padding:2px 0 0;min-width:0}.space-breadcrumbs button{padding:3px 8px;border:0;border-radius:6px;background:none;color:var(--accent);font:inherit;font-size:12px;cursor:pointer;overflow-wrap:anywhere;min-width:0}.space-breadcrumbs button:hover{background:var(--accent-soft)}.space-breadcrumbs button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.space-breadcrumbs button[aria-current]{color:var(--text);font-weight:600}.space-breadcrumbs>span{color:var(--muted)}.space-description{position:relative;padding-left:17px}.space-color{position:absolute;left:0;top:7px;width:7px;height:7px;border-radius:3px}.space-workbench .directory-browser{height:auto;padding-top:0}
</style>
