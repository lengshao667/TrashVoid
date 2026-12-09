<script setup>
import { actionError } from '../utils/file-action-copy.mjs'
import { locatePath } from '../utils/file-actions.mjs'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElAlert, ElInputNumber, ElMessage } from 'element-plus'
import 'element-plus/es/components/alert/style/css'
import 'element-plus/es/components/input-number/style/css'
import FileActionMenu from '../components/FileActionMenu.vue'
import LocalExplainButton from '../components/LocalExplainButton.vue'
import ScanProgress from '../components/ScanProgress.vue'
import { scanRoot } from '../utils/scan-root.mjs'
import { measuredPercent } from '../utils/scan-percent.mjs'

const props = defineProps({ drive: { type: String, default: 'C:' } })
const result = ref(null), loading = ref(false), saving = ref(false), checking = ref(false), error = ref('')
const mode = ref(localStorage.getItem('trashvoid-monitor-mode') === 'auto' ? 'auto' : 'manual')
const startNow = ref(true), startTime = ref(''), endTime = ref(''), booking = ref(false)
const minimumMb = ref(200), expanded = ref([]), details = ref({})
const scanScope = ref(scanRoot(props.drive))
let revision = 0, disposed = false, unsubscribe, appointmentPoll
const api = () => window.trashVoidAPI
const monitorPercent = ref(null)
const running = computed(() => checking.value || result.value?.phase === 'checking' || result.value?.phase === 'stopping')
const options = (offset = 0) => ({ drive: props.drive, scopeRoot: scanScope.value, minimumMb: minimumMb.value, mode: mode.value, offset })
function bytes(value) {
  const size = Math.abs(Number(value) || 0)
  if (size >= 1024 ** 3) return (size / 1024 ** 3).toFixed(2) + ' GB'
  if (size >= 1024 ** 2) return (size / 1024 ** 2).toFixed(1) + ' MB'
  if (size >= 1024) return (size / 1024).toFixed(1) + ' KB'
  return size + ' B'
}
const time = value => value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : ''
const timeRange = (from, to) => from && to ? `${time(from)}\n至 ${time(to)}` : '时间段未记录'
const activeAppointment = computed(() => ['pending', 'started', 'registering'].includes(result.value?.plan?.status))
const manualLabel = computed(() => result.value?.plan?.status === 'started' ? '记录终点' : '记录起点')
const measuredPair = computed(() => (result.value?.history || []).slice(-2))
const maxUsed = computed(() => Math.max(1, ...measuredPair.value.map(point => point.usedBytes || 0)))
function localStamp(value) {
  const d = new Date(value)
  return new Date(value - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
const earliest = computed(() => localStamp(Date.now()))
const latest = computed(() => localStamp(Date.now() + 7 * 86400000))
async function appointment(cancel = false) {
  const drive = props.drive
  booking.value = true; error.value = ''
  try {
    if (cancel) await api().cancelMonitorAppointment(drive)
    else await api().bookMonitorComparison({ drive, root: scanScope.value.trim(),
      start: startNow.value ? null : new Date(startTime.value).getTime(), end: new Date(endTime.value).getTime() })
    if (!disposed && props.drive === drive && mode.value === 'auto') await load()
  } catch (failure) { if (!disposed) error.value = actionError(failure, '预约未能更新。') }
  finally { if (!disposed) booking.value = false }
}
const emptyTitle = computed(() => result.value?.added > 0 ? '增加的内容未达到显示下限' : '这段时间没有净增加的文件')
const groupKey = group => JSON.stringify([group.path, group.dateCategory || 'known'])
const sections = computed(() => [{ key: 'comparison', groups: (result.value?.groups || []).filter(group =>
  group.present !== 0 && group.present !== false) }].filter(section => section.groups.length))

async function load(append = false, initial = false, pageOffset = null) {
  if (!api()?.diskMonitorReport) { error.value = /Electron/i.test(navigator.userAgent) ? '磁盘监管接口未加载，请更新并重新打开 TV。' : '请在桌面版使用磁盘监管。'; return }
  const request = ++revision, drive = props.drive
  loading.value = true; error.value = ''
  if (result.value) result.value = { ...result.value, groups: [] }
  expanded.value = []; details.value = {}
  try {
    const input = initial ? { drive, scopeRoot: scanScope.value, mode: mode.value } : options(pageOffset ?? (append ? result.value?.nextOffset ?? 0 : 0))
    const next = await api().diskMonitorReport(input)
    if (disposed || request !== revision || drive !== props.drive) return
    if (append && result.value?.at !== next.at) { await load(); return }
    if (initial) minimumMb.value = Number(next.minimumMb ?? minimumMb.value)
    result.value = { ...next, groups: [...new Map(next.groups.map(group => [groupKey(group), group])).values()] }
    if (!append) { expanded.value = []; details.value = {} }
  } catch (failure) { if (!disposed && request === revision) {
    error.value = actionError(failure, '记录读取失败，请重试。')
    if (result.value) result.value = { ...result.value, groups: [], verificationMessage: '当前内容暂时无法核实，旧记录已保留，请重试。' }
    expanded.value = []; details.value = {}
  } }
  finally { if (!disposed && request === revision) loading.value = false }
}
async function configure() {
  if (!api()?.diskMonitorConfigure || saving.value) return
  const drive = props.drive
  saving.value = true; error.value = ''
  try {
    await api().diskMonitorConfigure({ drive, minimumMb: Number(minimumMb.value ?? 100) })
    if (!disposed && props.drive === drive) await load()
  } catch (failure) {
    if (!disposed && props.drive === drive) {
      await load(false, true)
      if (!disposed && props.drive === drive) error.value = actionError(failure, '设置未保存，请重试。')
    }
  }
  finally { if (!disposed && props.drive === drive) saving.value = false }
}
async function check() {
  if (!api()?.diskMonitorCheck || running.value) return
  const drive = props.drive
  checking.value = true; error.value = ''; monitorPercent.value = null
  try { await api().diskMonitorCheck(drive, { root: scanScope.value.trim(), mode: 'manual' }); if (!disposed && props.drive === drive) await load() }
  catch (failure) { if (!disposed && props.drive === drive) error.value = actionError(failure, '检查失败，请重试。') }
  finally { if (!disposed && props.drive === drive) checking.value = false }
}
async function stop() {
  try { await api()?.cancelDiskMonitor?.(props.drive) }
  catch { ElMessage.error('暂时无法停止检查，请重试。') }
}
async function expand(group, append = false, pageOffset = null) {
  const key = groupKey(group), request = revision, drive = props.drive, at = result.value?.at
  if (pageOffset == null && !append && expanded.value.includes(key)) { expanded.value = expanded.value.filter(value => value !== key); return }
  if (!expanded.value.includes(key)) expanded.value.push(key)
  const previous = details.value[key]
  const offset = pageOffset ?? (append ? previous?.nextOffset ?? previous?.items?.length ?? 0 : 0)
  details.value = { ...details.value, [key]: { ...previous, items: [], loading: true, error: '' } }
  try {
    const next = await api().diskMonitorDetails({ ...options(offset), groupPath: group.path, dateCategory: group.dateCategory || 'known' })
    if (disposed || request !== revision || drive !== props.drive) return
    if (next.at != null && next.at !== at) { await load(); return }
    details.value = { ...details.value, [key]: { ...next, offset, items: [...new Map(next.items.map(item => [item.path, item])).values()], loading: false } }
  } catch (failure) {
    if (!disposed && request === revision) details.value = { ...details.value, [key]: { ...previous, items: [], total: 0, nextOffset: 0, loading: false, error: actionError(failure, '明细读取失败。') } }
  }
}
const monitorList = ref(null)
function location(target) { return locatePath(target) }
function refreshVisible() { if (!disposed && !loading.value && !saving.value && document.visibilityState !== 'hidden') load() }
watch(mode, value => {
  localStorage.setItem('trashvoid-monitor-mode', value)
  result.value = null
  load(false, true)
})
watch(() => props.drive, () => { scanScope.value = scanRoot(props.drive) })
watch(scanScope, () => { result.value = null; load() })
onMounted(() => {
  load(false, true)
  appointmentPoll = setInterval(() => {
    if (mode.value === 'auto' && activeAppointment.value && !booking.value) refreshVisible()
  }, 8000)
  window.addEventListener('focus', refreshVisible)
  document.addEventListener('visibilitychange', refreshVisible)
  unsubscribe = api()?.onDiskMonitorChanged?.(value => {
    if (disposed || value.drive !== props.drive || mode.value !== 'manual') return
    if (value.phase === 'checking') monitorPercent.value = measuredPercent(value)
    result.value = { ...(result.value || {}), ...value }
    if (value.phase !== 'checking') load()
  })
})
onBeforeUnmount(() => { disposed = true; revision++; clearInterval(appointmentPoll); unsubscribe?.(); window.removeEventListener('focus', refreshVisible); document.removeEventListener('visibilitychange', refreshVisible) })
</script>

<template>
  <main class="monitor-page workspace-page">
    <section class="workspace-panel monitor-panel">
      <header class="workspace-heading monitor-heading">
        <h1>磁盘监管</h1>

      </header>
      <el-alert v-if="error" :title="error" type="error" :closable="false" />
      <ScanProgress v-if="running" :playable="result?.phase !== 'stopping'" :percentage="running ? monitorPercent : null" :label="result?.phase === 'stopping' ? '正在停止检查…' : result?.scanPhase || '正在检查磁盘…'" :detail="['checking', 'stopping'].includes(result?.phase) ? `已查看 ${Number(result?.files || 0).toLocaleString()} 个文件` : ''" />
      <p v-else-if="result?.message" class="monitor-status">{{ result.message }}</p>
      <p v-if="result?.verificationMessage" class="monitor-status">{{ result.verificationMessage }}</p>
      <p v-if="result?.livePendingGroups" class="monitor-status">有 {{ result.livePendingGroups }} 组的部分文件待重新检查，数量先按上次记录展示。</p>
      <div class="monitor-toolbar">
        <div class="monitor-segment" role="tablist" aria-label="对比方式">
          <button type="button" role="tab" class="monitor-segment-btn" :class="{ 'is-active': mode === 'manual' }" :aria-selected="mode === 'manual'" :disabled="running || booking" @click="mode = 'manual'">手动对比</button>
          <button type="button" role="tab" class="monitor-segment-btn" :class="{ 'is-active': mode === 'auto' }" :aria-selected="mode === 'auto'" :disabled="running || booking" @click="mode = 'auto'">预约对比</button>
        </div>
        <span class="monitor-toolbar-divider" aria-hidden="true"></span>
        <label class="monitor-minimum"><span>增加至少</span><el-input-number v-model="minimumMb" :controls="false" :min="0" :max="1048576" :step="50" :precision="0" :disabled="loading || saving" aria-label="增加下限 MB" @change="configure" /><span>MB</span></label>
        <div v-if="mode === 'manual'" class="monitor-controls">
          <el-button v-if="running" @click="stop">停止检查</el-button>
          <el-button type="primary" :loading="running" :disabled="saving || !api()?.diskMonitorCheck" @click="check">{{ manualLabel }}</el-button>
        </div>
      </div>
      <template v-if="mode === 'auto'">
        <div v-if="activeAppointment" class="monitor-appointment">
          <span role="status">{{ result.plan.status === 'started' ? '起点已记录，等待终点' : '等待记录起点' }} · {{ time(result.plan.start) }} 至 {{ time(result.plan.end) }}</span>
          <el-button size="small" :disabled="booking" @click="appointment(true)">取消预约</el-button>
        </div>
        <form v-else class="monitor-appointment" @submit.prevent="appointment()">
          <label><input v-model="startNow" type="checkbox" /> 从现在开始</label>
          <label v-if="!startNow">开始 <input v-model="startTime" type="datetime-local" :min="earliest" :max="latest" required /></label>
          <label>结束 <input v-model="endTime" type="datetime-local" :min="earliest" :max="latest" required /></label>
          <el-button native-type="submit" size="small" type="primary" :loading="booking">保存预约</el-button>
        </form>
        <p v-if="activeAppointment && result.plan.message" class="monitor-status" role="status">{{ result.plan.message }}</p>
        <p v-if="result?.plan?.status === 'missed'" class="monitor-status">错过了起点和终点，请重新预约。</p>
        <p v-else-if="result?.plan?.status === 'cancelled'" class="monitor-status">预约已取消。</p>
      </template>
      <div v-if="!running && measuredPair.length" class="monitor-pair" aria-label="两次检查的磁盘占用">
        <div v-for="(point, i) in measuredPair" :key="point.at" class="monitor-pair-point">
          <span>{{ i === 0 ? '起点' : '终点' }} · {{ time(point.at) }}</span>
          <strong>{{ point.usedBytes == null ? '未取得容量' : bytes(point.usedBytes) }}</strong>
          <div v-if="point.usedBytes != null" class="monitor-pair-track" aria-hidden="true"><i :style="{ width: point.usedBytes / maxUsed * 100 + '%' }"></i></div>
        </div>
        <strong v-if="!result?.baseline && Number.isFinite(result?.usedDelta)" class="monitor-pair-delta">
          {{ result.usedDelta < 0 ? '占用减少' : result.usedDelta > 0 ? '占用增加' : '占用无变化' }}
          <template v-if="result.usedDelta">{{ bytes(result.usedDelta) }}</template>
        </strong>
      </div>
      <ScanProgress v-if="loading && !result?.recorded && !running" playable label="正在读取磁盘记录…" />
      <div v-else-if="!running && (!result?.recorded || result.baseline)" class="workspace-empty"><h2>{{ result?.baseline ? '首次记录已完成' : '尚无磁盘记录' }}</h2><p>{{ result?.baseline ? '这次已记下起点，记录终点后显示变化。' : mode === 'auto' ? '保存预约后，到点自动检查。' : '先记录起点，再记录终点。' }}</p></div>
      <div v-else-if="!running && !result?.groups?.length" class="workspace-empty"><h2>{{ result?.legacyUnverified || result?.liveHiddenGroups || result?.verificationMessage ? '没有已核实的当前文件' : emptyTitle }}</h2><p>{{ result?.unreadable ? '部分位置无法读取，不代表这些位置没有增加。' : '可调整文件增加下限。' }}</p></div>
      <div v-else-if="result?.groups?.length" ref="monitorList" class="monitor-results" tabindex="0" role="region" aria-label="目录增长清单"><template v-for="section in sections" :key="section.key">
      <div class="monitor-list data-table">
        <div class="data-head"><span>文件夹与文件</span><span>增加</span><span>增加时间段</span><span>操作</span></div>
        <div v-for="group in section.groups" :key="groupKey(group)" class="monitor-group" :data-monitor-key="groupKey(group)">
          <div class="data-row monitor-row"><div class="data-cell monitor-ident"><button v-if="group.kind === 'folder'" type="button" class="monitor-folder" :aria-expanded="expanded.includes(groupKey(group))" @click="expand(group)"><span aria-hidden="true">{{ expanded.includes(groupKey(group)) ? '▾' : '▸' }}</span>{{ group.name }}</button><strong v-else class="data-title">{{ group.name }}</strong><span class="data-path">{{ group.path }}</span><span v-if="group.kind === 'folder'" class="data-subtitle">{{ group.count }} 个文件增加</span></div><strong class="data-size monitor-added">+{{ bytes(group.added) }}</strong><span class="monitor-range">{{ timeRange(group.fromAt, group.toAt) }}</span><div class="data-actions"><FileActionMenu :context="group.name"><el-button size="small" @click="location(group.locationPath || group.path)">位置</el-button><LocalExplainButton v-if="group.present" :path="group.path" label="识别" /></FileActionMenu></div></div>
          <div v-if="expanded.includes(groupKey(group))" class="monitor-details">
            <p v-if="group.verificationPending" class="monitor-status">这组仍有文件待核对，以下只列出当前已确认的文件。</p>
            <p v-if="details[groupKey(group)]?.error" class="monitor-error">{{ details[groupKey(group)].error }}</p>
            <p v-if="details[groupKey(group)]?.liveHiddenItems" class="monitor-status">本页有 {{ details[groupKey(group)].liveHiddenItems }} 项已不在原位置或无法核实，已隐藏。重新检查可更新数量。</p>
            <div v-for="item in (details[groupKey(group)]?.items || []).filter(item => item.present !== 0 && item.present !== false)" :key="item.path" class="monitor-detail-row"><div class="monitor-ident"><strong>{{ item.name }}</strong><span class="data-path">{{ item.path }}</span><span class="data-subtitle">记录时大小 {{ bytes(item.afterBytes) }}</span></div><strong class="monitor-added">+{{ bytes(item.added) }}</strong><span class="monitor-range">{{ timeRange(item.fromAt, item.toAt) }}</span><FileActionMenu :context="item.name"><el-button size="small" @click="location(item.path)">位置</el-button><LocalExplainButton :path="item.path" label="识别" /></FileActionMenu></div>
            <div v-if="group.smallCount" class="monitor-detail-row monitor-small"><span>其他小文件合计 <span class="data-subtitle">{{ group.smallCount }} 个文件</span></span><strong class="monitor-added">+{{ bytes(group.smallAdded) }}</strong><span class="monitor-range">{{ timeRange(group.smallFromAt, group.smallToAt) }}</span></div>
            <p v-if="details[groupKey(group)]?.loading" class="monitor-status">正在核对明细…</p>
            <template v-else><el-button v-if="details[groupKey(group)]?.offset > 0" size="small" @click="expand(group, false, Math.max(0, details[groupKey(group)].offset - 30))">上一页文件</el-button><el-button v-if="(details[groupKey(group)]?.nextOffset ?? details[groupKey(group)]?.items?.length) < details[groupKey(group)]?.total" size="small" @click="expand(group, true)">下一页文件</el-button></template>
          </div>
        </div>
      </div>
      </template></div>
      <div class="monitor-pagination"><el-button v-if="result?.offset > 0" size="small" :disabled="loading" @click="load(false, false, Math.max(0, result.offset - 50))">上一页</el-button><el-button v-if="(result?.nextOffset ?? result?.groups?.length) < result?.totalGroups" size="small" :loading="loading" @click="load(true)">下一页</el-button></div>
      <details v-if="result?.at || result?.filterFromAt" class="monitor-more">
        <summary>检查详情</summary>
        <div class="monitor-window monitor-time">
          <span v-if="result?.filterFromAt">筛选范围：{{ time(result.filterFromAt) }} 至 {{ time(result.filterToAt) }}</span>
          <span v-if="result?.fromAt && !result?.baseline">实际检查：{{ time(result.fromAt) }} 至 {{ time(result.at) }}</span><span v-else-if="result?.at">记录于 {{ time(result.at) }}</span>
        </div>
        <p v-if="result?.unreadable" class="monitor-status">{{ result.unreadable }} 个位置无法读取，未计入增加量。</p>
        <p v-if="result?.limitedHistory" class="monitor-status">历史记录不完整，仅显示已保存的增加记录。</p>
        <p v-if="result?.legacyUnverified" class="monitor-status">旧版记录不能确认是否仍是同一文件，原记录已保留，不在当前列表中显示。</p>
        <p v-if="result?.liveHiddenGroups" class="monitor-status">已隐藏 {{ result.liveHiddenGroups }} 组已删除或无法核实的内容，可重新检查更新记录。</p>
        <p v-if="loading && result?.recorded && !running" class="monitor-status">正在核对当前文件…</p>
      </details>
    </section>
  </main>
</template>

<style scoped>
.monitor-range{color:var(--muted);font-size:12px;line-height:1.55;white-space:pre-line;overflow-wrap:anywhere}
.monitor-window{display:flex;flex-wrap:wrap;gap:6px 20px;margin:-4px 0 12px;line-height:1.6;overflow-wrap:anywhere}
.monitor-section-heading{margin:18px 0 10px}.monitor-section-heading h2{margin:0;font-size:15px;font-weight:650}.monitor-section-heading p{margin:5px 0 0;font-size:12px;line-height:1.6;color:var(--muted)}
.monitor-heading{display:flex;align-items:center;justify-content:space-between;gap:12px}.monitor-controls{display:flex;align-items:center;gap:8px}.monitor-page .workspace-heading{margin-bottom:10px}
.monitor-hint{margin:0 0 14px;color:var(--muted);font-size:13px;line-height:1.6}
.monitor-toolbar{display:flex;align-items:center;flex-wrap:wrap;gap:8px 10px;margin-bottom:10px}.monitor-period{width:126px}.monitor-minimum{display:flex;align-items:center;gap:5px;color:var(--muted);font-size:12px}
.monitor-time{font-size:12px;color:var(--muted)}.monitor-status{margin:6px 0;color:var(--muted);font-size:12px;line-height:1.65}
.monitor-more{margin:18px 0 0;padding-top:10px;border-top:1px solid var(--line);font-size:12px;color:var(--muted)}.monitor-more>summary{display:flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;color:var(--muted);list-style:none}.monitor-more>summary::-webkit-details-marker{display:none}.monitor-more>summary::before{content:'▸';color:var(--accent)}.monitor-more[open]>summary::before{content:'▾'}.monitor-more .monitor-window{margin:8px 0 4px}
.monitor-totals{display:flex;align-items:center;flex-wrap:wrap;gap:12px 28px;margin:10px 0 20px;font-size:12px;color:var(--muted)}.monitor-totals strong{margin-left:7px;color:var(--text);font-size:16px}.monitor-added,.monitor-totals strong.monitor-added{color:var(--accent)}.monitor-list{--data-columns:minmax(220px,1fr) 100px 190px 76px;--data-min-width:0}.monitor-ident{display:flex;flex-direction:column;min-width:0;gap:4px}.monitor-ident .data-path{display:block;white-space:normal;overflow-wrap:anywhere;font-size:12px}.monitor-folder{display:flex;align-items:baseline;gap:8px;border:0;padding:0;background:none;color:var(--text);font:inherit;font-size:14px;font-weight:650;text-align:left;cursor:pointer;overflow-wrap:anywhere}.monitor-folder span{color:var(--accent);flex-shrink:0}.monitor-folder:hover{color:var(--accent)}.monitor-folder:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.monitor-details{margin:0 16px 16px;padding:0 14px;border-left:2px solid var(--accent);background:var(--accent-soft)}.monitor-detail-row{display:grid;grid-template-columns:minmax(0,1fr) 96px 180px 64px;gap:16px;padding:8px 0;border-bottom:1px solid var(--line);align-items:start;font-size:13px}.monitor-detail-row:last-child{border-bottom:0}.monitor-small{color:var(--muted)}.monitor-error{color:var(--red);font-size:12px}.monitor-more{align-self:flex-start;margin-top:14px!important}.monitor-row:has(.file-action-trigger[aria-expanded="true"]){background:#f8faff}
@media(max-width:760px){.monitor-list{--data-columns:minmax(0,1fr) 76px 64px}.monitor-list .data-head>span:nth-child(3){display:none}.monitor-row>.monitor-range{grid-column:1/-1;grid-row:2}.monitor-row>.data-actions{grid-column:3;grid-row:1}.monitor-list .data-head{font-size:11px}.monitor-list .data-row{gap:8px;padding:8px 10px}.monitor-list .data-size{font-size:12px}.monitor-folder{font-size:13px}.monitor-details{margin-inline:8px;padding-inline:8px}.monitor-detail-row{grid-template-columns:minmax(0,1fr) 64px;gap:8px}.monitor-detail-row>.monitor-ident,.monitor-detail-row.monitor-small>span:first-child{grid-column:1/-1}.monitor-detail-row>strong,.monitor-detail-row>span:not(:first-child){grid-column:1}.monitor-detail-row>.file-action-menu{grid-column:2;grid-row:2/4}}
@media(max-width:520px){.monitor-heading{flex-wrap:wrap}.monitor-heading h1{width:100%}.monitor-controls{margin-left:auto}.monitor-toolbar{gap:8px}.monitor-period{width:106px}}
.monitor-toolbar { padding: 8px 0; margin-bottom: 6px; }
.monitor-appointment { display:flex; align-items:center; flex-wrap:wrap; gap:8px 14px; margin:0 0 8px; font-size:12px; color:var(--muted); }
.monitor-appointment input[type=datetime-local] { max-width:100%; border:1px solid var(--line); border-radius:5px; padding:4px; color:var(--text); }
.monitor-pair { display:flex; flex-wrap:wrap; align-items:center; gap:8px 20px; margin:0 0 12px; }
.monitor-pair-point { flex:1 1 150px; min-width:0; display:grid; grid-template-columns:1fr auto; gap:4px 10px; align-items:baseline; }
.monitor-pair-point span { color:var(--muted); font-size:11px; }
.monitor-pair-point strong,.monitor-pair-delta { white-space:nowrap; font-size:13px; }
.monitor-pair-delta { color:var(--accent); }
.monitor-pair-track { grid-column:1 / -1; background:var(--panel-2); border-radius:4px; height:5px; }
.monitor-pair-track i { display:block; background:var(--accent); height:100%; border-radius:inherit; }
</style>


<style scoped>
.monitor-results{max-height:calc(100dvh - 430px);min-height:180px;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable;padding-right:10px}.monitor-results:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.monitor-results .monitor-section-heading{margin-top:0;padding-top:10px}.monitor-results .data-head{position:sticky;top:0;z-index:2;background:var(--panel-2)}.monitor-pagination{padding:12px 0}.monitor-panel>.feature-graphic{margin:4px 0 14px;padding:12px 0}.monitor-panel>.workspace-heading{position:sticky;top:0;z-index:3;background:var(--panel);padding-block:8px}
@media(max-width:760px){.monitor-results{max-height:55dvh;min-height:220px}}
.monitor-toolbar { padding: 8px 0; margin-bottom: 6px; }
.monitor-appointment { display:flex; align-items:center; flex-wrap:wrap; gap:8px 14px; margin:0 0 8px; font-size:12px; color:var(--muted); }
.monitor-appointment input[type=datetime-local] { max-width:100%; border:1px solid var(--line); border-radius:5px; padding:4px; color:var(--text); }
.monitor-pair { display:flex; flex-wrap:wrap; align-items:center; gap:8px 20px; margin:0 0 12px; }
.monitor-pair-point { flex:1 1 150px; min-width:0; display:grid; grid-template-columns:1fr auto; gap:4px 10px; align-items:baseline; }
.monitor-pair-point span { color:var(--muted); font-size:11px; }
.monitor-pair-point strong,.monitor-pair-delta { white-space:nowrap; font-size:13px; }
.monitor-pair-delta { color:var(--accent); }
.monitor-pair-track { grid-column:1 / -1; background:var(--panel-2); border-radius:4px; height:5px; }
.monitor-pair-track i { display:block; background:var(--accent); height:100%; border-radius:inherit; }
</style>

<style scoped>
.monitor-overview{display:grid;grid-template-columns:minmax(230px,.7fr) minmax(0,1.3fr);gap:54px;align-items:center;min-height:280px;padding:20px 0 30px}.monitor-hero{display:flex;flex-direction:column;align-items:flex-start;gap:16px;min-width:0}.monitor-hero>span{font-size:12px;color:var(--muted)}.monitor-hero>strong{font-size:42px;line-height:1.2;font-weight:500;letter-spacing:-1px;font-variant-numeric:tabular-nums;color:var(--accent)}.monitor-hero>p{margin:0;color:var(--muted);font-size:12px;line-height:1.7}.monitor-hero .monitor-last-check{font-size:11px;line-height:1.6}.monitor-hero .monitor-uncertain{color:var(--amber)}.monitor-toolbar{position:sticky;top:0;z-index:3;background:var(--panel);padding:16px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line);margin:0 0 16px;gap:12px 20px}.monitor-controls{display:flex;gap:8px;margin-left:auto;flex-wrap:wrap}.monitor-panel>.workspace-heading{position:static;padding:0}.monitor-results{max-height:calc(100dvh - 510px);min-height:190px}.monitor-section-heading p{font-size:11px}.monitor-panel .workspace-empty{min-height:190px}
@media(max-width:1050px){.monitor-overview{gap:26px;grid-template-columns:minmax(190px,.7fr) minmax(0,1.3fr)}.monitor-hero>strong{font-size:34px}}@media(max-width:760px){.monitor-overview{grid-template-columns:1fr;gap:28px;padding-top:12px;min-height:0}.monitor-controls{margin-left:0}.monitor-results{max-height:55dvh}.monitor-toolbar{position:static}.monitor-hero{gap:12px}}
.monitor-toolbar { padding: 8px 0; margin-bottom: 6px; }
.monitor-appointment { display:flex; align-items:center; flex-wrap:wrap; gap:8px 14px; margin:0 0 8px; font-size:12px; color:var(--muted); }
.monitor-appointment input[type=datetime-local] { max-width:100%; border:1px solid var(--line); border-radius:5px; padding:4px; color:var(--text); }
.monitor-pair { display:flex; flex-wrap:wrap; align-items:center; gap:8px 20px; margin:0 0 12px; }
.monitor-pair-point { flex:1 1 150px; min-width:0; display:grid; grid-template-columns:1fr auto; gap:4px 10px; align-items:baseline; }
.monitor-pair-point span { color:var(--muted); font-size:11px; }
.monitor-pair-point strong,.monitor-pair-delta { white-space:nowrap; font-size:13px; }
.monitor-pair-delta { color:var(--accent); }
.monitor-pair-track { grid-column:1 / -1; background:var(--panel-2); border-radius:4px; height:5px; }
.monitor-pair-track i { display:block; background:var(--accent); height:100%; border-radius:inherit; }
</style>

<style scoped>
.monitor-overview{min-height:0;padding:4px 0 10px;align-items:center}.monitor-hero{gap:8px}.monitor-hero>strong{font-size:34px}.monitor-toolbar{margin-bottom:8px;padding-block:12px}.monitor-results{max-height:calc(100dvh - 430px);min-height:220px}.monitor-results .monitor-section-heading{padding-top:12px}.monitor-section-heading:empty{display:none}@media(max-width:760px){.monitor-overview{min-height:0}.monitor-results{max-height:60dvh}}
.monitor-toolbar { padding: 8px 0; margin-bottom: 6px; }
.monitor-appointment { display:flex; align-items:center; flex-wrap:wrap; gap:8px 14px; margin:0 0 8px; font-size:12px; color:var(--muted); }
.monitor-appointment input[type=datetime-local] { max-width:100%; border:1px solid var(--line); border-radius:5px; padding:4px; color:var(--text); }
.monitor-pair { display:flex; flex-wrap:wrap; align-items:center; gap:8px 20px; margin:0 0 12px; }
.monitor-pair-point { flex:1 1 150px; min-width:0; display:grid; grid-template-columns:1fr auto; gap:4px 10px; align-items:baseline; }
.monitor-pair-point span { color:var(--muted); font-size:11px; }
.monitor-pair-point strong,.monitor-pair-delta { white-space:nowrap; font-size:13px; }
.monitor-pair-delta { color:var(--accent); }
.monitor-pair-track { grid-column:1 / -1; background:var(--panel-2); border-radius:4px; height:5px; }
.monitor-pair-track i { display:block; background:var(--accent); height:100%; border-radius:inherit; }
</style>
<style scoped>
.monitor-page.workspace-page{height:100dvh;min-height:0;padding-bottom:16px;overflow:hidden}
.monitor-panel{height:100%;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin}
.monitor-panel>.monitor-results{flex:1 1 0;min-height:100px;max-height:none;overflow-y:auto;scrollbar-width:thin}
.monitor-panel>.workspace-empty{flex:1 1 0;min-height:130px}
.monitor-pagination{padding-block:8px;flex-shrink:0}.monitor-pagination:empty{display:none}
.monitor-more{max-height:140px;min-height:28px;overflow-y:auto;scrollbar-width:thin;margin-top:8px!important;padding-top:8px}
.monitor-more>summary{position:sticky;top:0;background:var(--panel);padding-bottom:4px}
@media(max-height:740px){.monitor-toolbar{padding-block:8px}.monitor-more{max-height:100px}}
@media(max-width:760px){.monitor-overview{gap:12px}}
.monitor-toolbar { padding: 8px 0; margin-bottom: 6px; }
.monitor-appointment { display:flex; align-items:center; flex-wrap:wrap; gap:8px 14px; margin:0 0 8px; font-size:12px; color:var(--muted); }
.monitor-appointment input[type=datetime-local] { max-width:100%; border:1px solid var(--line); border-radius:5px; padding:4px; color:var(--text); }
.monitor-pair { display:flex; flex-wrap:wrap; align-items:center; gap:8px 20px; margin:0 0 12px; }
.monitor-pair-point { flex:1 1 150px; min-width:0; display:grid; grid-template-columns:1fr auto; gap:4px 10px; align-items:baseline; }
.monitor-pair-point span { color:var(--muted); font-size:11px; }
.monitor-pair-point strong,.monitor-pair-delta { white-space:nowrap; font-size:13px; }
.monitor-pair-delta { color:var(--accent); }
.monitor-pair-track { grid-column:1 / -1; background:var(--panel-2); border-radius:4px; height:5px; }
.monitor-pair-track i { display:block; background:var(--accent); height:100%; border-radius:inherit; }
</style>

<style scoped>
.monitor-segment{display:inline-grid;grid-auto-flow:column;grid-auto-columns:1fr;padding:3px;border-radius:10px;background:var(--fill,#eef1f6)}
.monitor-segment-btn{border:0;background:transparent;color:var(--muted);font:inherit;font-size:13px;font-weight:500;padding:7px 18px;border-radius:7.5px;cursor:pointer;white-space:nowrap;transition:background-color .16s cubic-bezier(0.22,1,0.36,1),color .16s cubic-bezier(0.22,1,0.36,1),box-shadow .16s cubic-bezier(0.22,1,0.36,1)}
.monitor-segment-btn:hover:not(:disabled){color:var(--text)}
.monitor-segment-btn.is-active{background:#ffffff;color:var(--text);font-weight:600;box-shadow:0 1px 3px rgba(15,23,42,.08),0 0 0 .5px rgba(15,23,42,.06)}
.monitor-segment-btn:disabled{cursor:not-allowed;opacity:.6}
.monitor-segment-btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media(prefers-reduced-motion:reduce){.monitor-segment-btn{transition:none}}
</style>
