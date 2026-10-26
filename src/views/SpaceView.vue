<script setup>
import { locatePath, confirmFileTrash, notifyTrashed } from '../utils/file-actions.mjs'
import { FILE_TRASH_LABEL } from '../utils/file-action-copy.mjs'
import { plainLanguage } from '../utils/plain-language.mjs'
import { purposeText } from '../utils/core-explanation.mjs'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import LocalExplainButton from '../components/LocalExplainButton.vue'
import ApplicationUninstallButton from '../components/ApplicationUninstallButton.vue'
import FileActionMenu from '../components/FileActionMenu.vue'
import ScanProgress from '../components/ScanProgress.vue'
import { scanRoot } from '../utils/scan-root.mjs'
import SystemCleanupEntry from '../components/SystemCleanupEntry.vue'
import { formatBytes } from '../utils/space-summary.mjs'
import { mergeRestoredAdvice } from '../utils/space-advice-restore.mjs'
const props = defineProps({ drive: String, capacitySnapshot: { type: Object, default: null } })
const emit = defineEmits(['feature', 'capacity-done', 'busy-change', 'scope-change'])
const scanScope = ref(scanAnchor(props.capacitySnapshot?.root))
function scanAnchor(saved) { return saved || scanRoot(props.drive) }
const busy = ref(false)
const stopping = ref(false)
const progress = ref({})
const scanId = ref('')
const mode = ref(props.capacitySnapshot ? 'advice' : 'disk')
const selectedDirectory = ref(null)
const deletingAdvice = ref('')
const savingKeep = ref('')
const restoreMessage = ref('')
const keptItems = ref(props.capacitySnapshot?.advice?.keptItems || [])
const preferenceError = ref('')
const loadingKeeps = ref(false)
watch(() => Boolean(deletingAdvice.value) || Boolean(savingKeep.value), value => emit('busy-change', value), { immediate: true })
watch(() => props.drive, () => { scanScope.value = scanRoot(props.drive) })
watch(scanScope, () => { selectedDirectory.value = null; loadedRoots.value = null; emit('scope-change', props.drive) })
const removedAdviceIds = ref([])
const api = window.trashVoidAPI
onMounted(async () => {
  if (!api?.listSpaceAdviceKept) return
  loadingKeeps.value = true
  try { keptItems.value = await api.listSpaceAdviceKept() }
  catch (error) { preferenceError.value = error.message || '保留清单无法读取，暂不提供清理建议。' }
  finally { loadingKeeps.value = false }
})
let requestRevision = 0
const loadedRoots = ref(null)
const capacityRows = computed(() => selectedDirectory.value?.children || loadedRoots.value || props.capacitySnapshot?.roots || [])
const capacityTotal = computed(() => selectedDirectory.value?.total ?? props.capacitySnapshot?.rootCount ?? capacityRows.value.length)
const stopProgress = api?.onCapacityProgress?.(value => { if (value.scanId === scanId.value) progress.value = { ...value, ...(stopping.value ? { phase: '正在停止统计' } : {}) } })
async function startCapacity() {
  if (busy.value) return
  if (!api?.scanCapacity) return ElMessage.info('请在桌面版统计磁盘容量。')
  busy.value = true; stopping.value = false; progress.value = { bytes: 0, files: 0, directories: 0, unreadable: 0 }
  const revision = ++requestRevision, drive = props.drive
  scanId.value = crypto.randomUUID()
  selectedDirectory.value = null; loadedRoots.value = null; limit.value = 30
  try {
    const result = await api.scanCapacity(drive, scanId.value, { root: scanScope.value.trim() })
    if (revision !== requestRevision || drive !== props.drive) return
    emit('capacity-done', result); mode.value = 'advice'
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
    limit.value = 30
    return
  }
  if (!api?.getCapacityChildren || !props.capacitySnapshot?.capacityToken) return ElMessage.info('当前统计没有可继续展开的目录。')
  progress.value = { phase: '正在展开目录' }
  busy.value = true
  const revision = ++requestRevision, drive = props.drive
  try {
    const result = await api.getCapacityChildren(props.capacitySnapshot.capacityToken, item.path)
    if (revision !== requestRevision || drive !== props.drive) return
    selectedDirectory.value = { ...item, children: result.children || [], total: result.total ?? result.children?.length ?? 0, hasChildren: true }
    limit.value = 30
  } catch (error) { if (revision === requestRevision) ElMessage.error(error.message || '目录展开失败，请重新统计。') }
  finally { if (revision === requestRevision) busy.value = false }
}
async function loadMoreCapacity() {
  if (busy.value) return
  if (limit.value < capacityRows.value.length) { limit.value += 30; return }
  const token = props.capacitySnapshot?.capacityToken
  const target = selectedDirectory.value?.path || props.capacitySnapshot?.root
  if (!token || !target) return
  const revision = ++requestRevision
  busy.value = true; progress.value = { phase: '正在读取下一页目录' }
  try {
    const result = await api.getCapacityChildren(token, target, capacityRows.value.length, 30)
    if (revision !== requestRevision || token !== props.capacitySnapshot?.capacityToken) return
    const rows = [...capacityRows.value, ...result.children]
    if (selectedDirectory.value) selectedDirectory.value = { ...selectedDirectory.value, children: rows, total: result.total }
    else loadedRoots.value = rows
    limit.value += 30
  } catch (error) { if (revision === requestRevision) ElMessage.error(error.message || '目录读取失败，请重试。') }
  finally { if (revision === requestRevision) busy.value = false }
}
onBeforeUnmount(() => { requestRevision++; stopCapacity(); stopProgress?.(); emit('busy-change', false) })
const limit = ref(30)
const keepKeys = computed(() => new Set(keptItems.value.map(item => item.key)))
const adviceError = computed(() => preferenceError.value || props.capacitySnapshot?.advice?.preferenceError || '')
const adviceGroups = computed(() => adviceError.value ? [] : (props.capacitySnapshot?.advice?.groups || [])
  .filter(group => ['priority', 'confirm'].includes(group.key)).map(group => ({
  ...group,
  items: group.items.filter(item => !removedAdviceIds.value.includes(item.id) && !keepKeys.value.has(item.preferenceKey) &&
    ['trash', 'trash-after-confirm', 'uninstall'].includes(item.action))
})))
const expandedAdvice = ref(['priority', 'confirm-files'])
watch(() => props.drive, () => {
  requestRevision++
  stopCapacity(); scanId.value = ''; progress.value = {}; busy.value = false; stopping.value = false
  loadedRoots.value = null
  selectedDirectory.value = null; limit.value = 30; removedAdviceIds.value = []
  restoreMessage.value = ''
  mode.value = 'advice'
})
watch(() => props.capacitySnapshot?.capacityToken, () => {
  loadedRoots.value = null
  selectedDirectory.value = null; limit.value = 30
  mode.value = 'advice'
})
const adviceSections = computed(() => adviceGroups.value.flatMap(group => {
  if (group.key === 'confirm') {
    return [
      { key: 'confirm-files', groupKey: group.key, title: '由你决定的文件', note: '先看内容，大不等于该删除；移入回收站后仍占空间。', items: group.items.filter(item => item.itemType !== 'app') },
      { key: 'confirm-apps', groupKey: group.key, title: '由你决定的应用', note: '先看占用 200 MB 以上的应用，其他应用可在应用页查看。使用情况未知，确认不用再卸载。', items: group.items.filter(item => item.itemType === 'app') }
    ]
  }
  return [{ key: group.key, groupKey: group.key, title: group.title, note: group.note, items: group.items }]
}))
const activeAdviceSections = computed(() => adviceSections.value.filter(section => section.items.length > 0))
function toggleAdviceSection(key) {
  expandedAdvice.value = expandedAdvice.value.includes(key)
    ? expandedAdvice.value.filter(item => item !== key)
    : [...expandedAdvice.value, key]
}
watch(() => props.capacitySnapshot?.adviceToken, () => {
  removedAdviceIds.value = []
  restoreMessage.value = ''
  expandedAdvice.value = ['priority', 'confirm-files']
  if (Array.isArray(props.capacitySnapshot?.advice?.keptItems)) keptItems.value = props.capacitySnapshot.advice.keptItems
})
const keptRecords = computed(() => keptItems.value)
const adviceNoticeOpen = ref(false)
const adviceNoticeId = 'space-advice-notice'
function adviceTitle(section) {
  return section.key === 'priority' ? '安装包' : section.key === 'confirm-files' ? '个人文件' : '应用'
}
async function keepAdvice(item) {
  if (!api?.keepSpaceAdvice || savingKeep.value || deletingAdvice.value || loadingKeeps.value) return
  const token = props.capacitySnapshot?.adviceToken
  savingKeep.value = item.id
  try {
    keptItems.value = await api.keepSpaceAdvice(token, item.id)
    ElMessage.success('已保留，以后不再推荐这个项目；不会移动文件或更改其他清理规则。')
  } catch (error) { ElMessage.error(error.message || '保留未保存，请重试。') }
  finally { savingKeep.value = '' }
}
async function restoreAdvice(item) {
  if (!api?.restoreSpaceAdvice || busy.value || loadingKeeps.value || savingKeep.value || deletingAdvice.value) return
  const snapshot = props.capacitySnapshot, token = snapshot?.adviceToken, drive = props.drive, revision = requestRevision
  savingKeep.value = item.key
  restoreMessage.value = ''
  try {
    const reply = await api.restoreSpaceAdvice(item.key, token)
    if (revision !== requestRevision || drive !== props.drive || token !== props.capacitySnapshot?.adviceToken) return
    const legacy = Array.isArray(reply)
    keptItems.value = legacy ? reply : reply.records
    if (!legacy && snapshot) emit('capacity-done', { ...snapshot, advice: mergeRestoredAdvice(snapshot.advice, reply) })
    if (legacy || reply.status === 'restored') {
      mode.value = 'advice'
      const groups = legacy ? snapshot?.advice?.groups || [] : reply.groups
      for (const group of groups) for (const row of group.items) if (row.preferenceKey === item.key) {
        const section = group.key === 'priority' ? 'priority' : row.itemType === 'app' ? 'confirm-apps' : 'confirm-files'
        if (!expandedAdvice.value.includes(section)) expandedAdvice.value.push(section)
      }
      ElMessage.success(legacy ? '推荐设置已恢复。若当前列表缺少这个项目，请重新统计。' : reply.message)
    } else { restoreMessage.value = reply.message; ElMessage.warning(reply.message) }
  } catch (error) { ElMessage.error(error.message || '未能恢复推荐，请重试。') }
  finally { savingKeep.value = '' }
}
function locate(item) { return locatePath(item.path) }
async function trashAdvice(item) {
  if (!api?.trashSpaceAdvice || !props.capacitySnapshot?.adviceToken || deletingAdvice.value || savingKeep.value || adviceError.value || loadingKeeps.value) return
  const token = props.capacitySnapshot.adviceToken, drive = props.drive
  try {
    if (!await confirmFileTrash(item, item.group === 'priority' ? '请确认安装已完成，也不需要留作重装；文件会移入回收站。' : '')) return
  } catch { return }
  if (deletingAdvice.value || savingKeep.value || loadingKeeps.value || token !== props.capacitySnapshot?.adviceToken || drive !== props.drive || keepKeys.value.has(item.preferenceKey)) return
  deletingAdvice.value = item.id
  try {
    await api.trashSpaceAdvice(token, item.id)
    if (drive === props.drive) removedAdviceIds.value.push(item.id)
    notifyTrashed()
  } catch (error) {
    ElMessage.error(error.message || '没有移动这个文件，请重新完整统计后再试。')
  } finally {
    deletingAdvice.value = ''
  }
}
</script>
<template>
  <main class="space-page workspace-page">
    <section class="workspace-panel">
    <header class="workspace-heading"><h1>{{ drive }} 空间去哪了？</h1>
      <div class="space-toolbar">
        <el-button type="primary" :disabled="busy" @click="startCapacity">{{ capacitySnapshot ? '重新统计' : '开始统计' }}</el-button>
        <el-button text :disabled="busy" @click="$emit('feature', 'reports')">导出分析报告</el-button>
      </div>
    </header>
    <SystemCleanupEntry :disabled="busy || Boolean(deletingAdvice) || Boolean(savingKeep)" />
    <section class="capacity-panel" aria-label="所选范围容量统计">
      <div v-if="busy">
        <ScanProgress playable :label="progress.phase || '正在读取文件信息'" :detail="progress.files != null ? `已检查 ${Number(progress.files || 0).toLocaleString()} 个文件、${Number(progress.directories || 0).toLocaleString()} 个目录 · 已统计 ${formatBytes(progress.bytes)}${progress.unreadable ? ` · ${progress.unreadable} 个位置无法读取` : ''}` : ''" />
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
        <p class="space-note">本次范围：{{ capacitySnapshot.root }}</p>
        <div class="capacity-overview"><span v-if="Number.isFinite(capacitySnapshot.drive.usedBytes)">整盘已用 <strong>{{ formatBytes(capacitySnapshot.drive.usedBytes) }}</strong></span><span v-if="Number.isFinite(capacitySnapshot.drive.freeBytes)">整盘剩余 <strong>{{ formatBytes(capacitySnapshot.drive.freeBytes) }}</strong></span><span>所选范围文件大小合计 <strong>{{ formatBytes(capacitySnapshot.bytes) }}</strong></span></div>
        <div class="capacity-status"><span :class="{ 'advice-partial': capacitySnapshot.cancelled || capacitySnapshot.partial }">{{ capacitySnapshot.cancelled ? '已停止，只显示部分结果' : capacitySnapshot.partial ? '统计不完整，只显示已读到的内容' : '统计完成' }}</span><span>已检查 {{ Number(capacitySnapshot.files).toLocaleString() }} 个文件</span></div>
        <p class="space-note">目录按文件大小统计，不等于实际占用。压缩或未写满的文件可能实际占用更少。</p>
        <details class="capacity-details"><summary>统计详情</summary>
          <p>{{ capacitySnapshot.unreadable }} 个位置无法读取，跳过 {{ capacitySnapshot.linksSkipped }} 个指向其他位置的入口，去除 {{ capacitySnapshot.duplicateLinks }} 个指向同一文件的重复路径。</p>
          <p>统计时间：{{ new Date(capacitySnapshot.scannedAt).toLocaleString('zh-CN', { hour12: false }) }}。文件发生变化后可重新统计。</p>
          <p v-if="capacitySnapshot.wholeDrive">文件大小和 Windows 已用空间可能不同：同一份文件的多个路径只算一次，Windows 自身记录信息也占空间；权限、压缩、未写满的文件和扫描时的变化也会影响结果。当前差额：{{ capacitySnapshot.usedSpaceDifference < 0 ? '−' : '' }}{{ formatBytes(Math.abs(capacitySnapshot.usedSpaceDifference)) }}。</p>
          <p v-for="issue in capacitySnapshot.issues" :key="issue.path" class="capacity-issue">{{ issue.path }} · {{ issue.reason }}</p>
        </details>
      </template>
      <p v-else-if="!busy" class="space-note">选好范围后点击“开始统计”。进入页面不会自动扫描，只读取文件属性，不会删除文件。</p>
    </section>
    <nav v-if="capacitySnapshot" class="space-modes" aria-label="空间整理功能">
      <button type="button" :class="{ active: mode === 'advice' }" :aria-pressed="mode === 'advice'" :disabled="busy || !capacitySnapshot.advice" @click="mode = 'advice'; selectedDirectory = null">清理建议</button>
      <button type="button" :class="{ active: mode === 'disk' }" :aria-pressed="mode === 'disk'" :disabled="busy" @click="mode = 'disk'; selectedDirectory = null; limit = 30">磁盘目录</button>
    </nav>
    <template v-if="capacitySnapshot && mode === 'advice'">
      <div class="advice-intro"><h2 class="visually-hidden">清理建议</h2><p>只处理确认不用的项目。占用不等于可释放容量，移入回收站后仍占空间。</p><button type="button" class="quiet-action" :aria-expanded="adviceNoticeOpen" :aria-controls="adviceNoticeId" @click="adviceNoticeOpen = !adviceNoticeOpen">建议说明</button></div>
      <p v-if="adviceError" class="advice-partial" role="alert">{{ adviceError }} 暂不展示可处理目标，磁盘目录仍可查看。</p>
      <div v-if="adviceNoticeOpen" :id="adviceNoticeId" class="advice-notice"><p>{{ capacitySnapshot.advice?.retainedNotice || '系统组件、应用依赖和用途未确认的内容不列为清理目标；仍可在磁盘目录查看。' }}</p><p>{{ capacitySnapshot.advice?.candidateNotice || '这里只展示部分候选；列表中的占用不能当作实际可释放总量。' }}</p><p>日常缓存在日常清理处理；这里只检查安装包、较大文件及占用 200 MB 以上的应用。应用使用情况未知，其他应用可在应用页查看。</p></div>
      <p v-if="!activeAdviceSections.length && !adviceError" class="data-empty">本次没有新的处理目标。已保留的项目可以在下方恢复推荐。</p>
      <section v-for="section in activeAdviceSections" :key="section.key" class="advice-group" :class="'advice-' + section.groupKey">
        <button type="button" class="advice-heading" :aria-expanded="expandedAdvice.includes(section.key)" @click="toggleAdviceSection(section.key)">
          <span class="advice-chevron" aria-hidden="true">{{ expandedAdvice.includes(section.key) ? '⌄' : '›' }}</span>
          <span class="advice-heading-main"><strong>{{ adviceTitle(section) }}</strong><small>{{ section.key === 'priority' ? '确认安装已完成再处理' : section.key === 'confirm-apps' ? '确认不用再卸载' : '先看内容再决定' }}</small></span>
          <b>{{ section.items.length }} 项</b>
        </button>
        <div v-if="expandedAdvice.includes(section.key)" class="advice-list data-table readable-table">
          <div class="data-head"><span>名称与用途</span><span>占用参考</span><span>为什么先看它</span><span>操作</span></div>
          <article v-for="item in section.items" :key="item.id" class="space-row data-row">
            <div class="space-description data-cell" :title="item.path">
              <div class="data-heading"><strong v-if="item.itemType === 'app'" class="data-title">{{ item.name }}</strong><LocalExplainButton v-else class="data-title" :path="item.path" :label="item.name" as-title /><span class="data-kind">{{ item.contentLabel || (item.subtype === 'installer' ? '安装包' : item.subtype === 'installer-review' ? '安装包待确认' : item.itemType === 'app' ? '应用' : item.subtype === 'system' ? '系统内容' : '大文件') }}</span></div>
              <span v-if="item.itemType === 'app'" class="data-subtitle" :title="purposeText(item)">{{ purposeText(item) }}</span>
            </div>
            <div class="data-cell"><strong class="data-size">{{ item.bytes == null ? '大小未知' : (item.sizePartial ? '至少 ' : item.itemType === 'app' && item.sizeScope === 'registry-estimate' ? '约 ' : '') + formatBytes(item.bytes) }}</strong><span v-if="item.itemType === 'app'" class="data-subtitle">使用情况未知</span></div>
            <div class="data-cell advice-evidence">
              <span class="advice-reason">{{ plainLanguage(item.recommendation || (item.itemType === 'app' ? '占用较大的应用，是否仍在使用需要你确认。' : '允许单独处理的文件，先看内容再决定是否保留。')) }}</span>
            </div>
            <div class="space-actions data-actions">
              <FileActionMenu :context="item.name">
              <el-button v-if="item.action === 'trash' || item.action === 'trash-after-confirm'" class="advice-action advice-action--danger" size="small" :loading="deletingAdvice === item.id" :disabled="!!deletingAdvice || !!savingKeep || loadingKeeps" @click="trashAdvice(item)">{{ FILE_TRASH_LABEL }}</el-button>
              <ApplicationUninstallButton v-else-if="item.action === 'uninstall'" class="advice-action advice-action--danger" :disabled="!!savingKeep || !!deletingAdvice || loadingKeeps" :name="item.name" :reference="{ source: 'advice', id: item.id, token: capacitySnapshot.adviceToken }" />
              <span v-else :class="section.groupKey === 'forbidden' ? 'advice-blocked' : 'data-action-note'" :title="plainLanguage(item.impact)">{{ item.actionLabel || '先确认用途' }}</span>
              <button v-if="api?.keepSpaceAdvice" type="button" class="advice-action advice-action--keep" :aria-label="item.itemType === 'app' ? '还在用，不再推荐' : '保留，不再推荐'" :disabled="!!savingKeep || !!deletingAdvice || loadingKeeps" @click="keepAdvice(item)">{{ savingKeep === item.id ? '正在保存…' : item.itemType === 'app' ? '还在用' : '保留' }}</button>
              <el-button v-if="item.path" class="advice-action advice-action--view" size="small" @click="locate(item)">位置</el-button>
              <LocalExplainButton v-if="item.path" class="advice-action advice-action--view" :path="item.path" label="识别" />
              </FileActionMenu>
            </div>
          </article>
        </div>
      </section>
      <details v-if="keptRecords.length" class="advice-kept">
        <summary>已保留、不再推荐的项目（所有磁盘，共 {{ keptRecords.length }} 项）</summary>
        <p>恢复时会重新核对当前状态，符合条件的项目会回到建议列表；不会删除文件。</p>
        <div v-for="item in keptRecords" :key="item.key" class="advice-kept-row"><div class="advice-kept-ident"><strong>{{ item.name }}</strong><span class="data-path">{{ item.path }}</span></div><FileActionMenu :context="item.name"><el-button class="advice-action advice-action--view" size="small" :loading="savingKeep === item.key" :disabled="busy || loadingKeeps || !!savingKeep || !!deletingAdvice" @click="restoreAdvice(item)">{{ savingKeep === item.key ? '正在核对…' : '恢复推荐' }}</el-button><el-button class="advice-action advice-action--view" size="small" @click="locate(item)">位置</el-button></FileActionMenu></div>
      </details>
      <p v-if="restoreMessage" class="space-notice" role="status">{{ restoreMessage }}</p>
    </template>
    <template v-else-if="capacitySnapshot && mode === 'disk'">
      <el-button v-if="selectedDirectory" size="small" @click="selectedDirectory = null; limit = 30">返回统计根目录</el-button>
      <h2 v-if="selectedDirectory">{{ selectedDirectory.name }}</h2>
      <div class="directory-list data-table readable-table">
        <div class="data-head"><span>名称与位置</span><span>内容统计</span><span>文件大小</span><span>操作</span></div>
        <article v-for="item in capacityRows.slice(0, limit)" :key="item.path" class="space-row data-row">
          <div class="space-description data-cell"><LocalExplainButton class="data-title" :path="item.path" :label="item.name" as-title /><span class="data-path">{{ item.path }}</span></div>
          <div class="data-cell"><span>{{ item.children?.length || item.hasChildren ? '文件夹' : '文件' }}</span><span class="data-subtitle">{{ item.files == null ? '文件数未知' : Number(item.files).toLocaleString() + ' 个文件' }}</span><span v-if="item.unreadable" class="data-subtitle">{{ item.unreadable }} 处未读到</span></div>
          <strong class="data-cell data-size">{{ item.unreadable && !item.files ? '无法读取' : `${item.unreadable ? '至少 ' : ''}${formatBytes(item.bytes)}` }}</strong>
          <div class="space-actions data-actions"><FileActionMenu :context="item.name"><el-button v-if="item.children?.length || item.hasChildren" :disabled="busy" size="small" @click="openCapacityDirectory(item)">下一级</el-button><LocalExplainButton :path="item.path" :disabled="busy" /><el-button size="small" @click="locate(item)">位置</el-button></FileActionMenu></div>
        </article>
        <p v-if="!capacityRows.length" class="data-empty">这个目录没有可显示的项目。</p>
      </div>
      <el-button v-if="capacityTotal > limit" :disabled="busy" @click="loadMoreCapacity">显示更多</el-button>
    </template>
    <div v-else-if="!busy" class="space-empty workspace-empty"><h2>还没有容量统计</h2><p>选择文件夹或磁盘范围，再点击“开始统计”。</p></div>
    </section>
  </main>
</template>
<style scoped>
.space-toolbar,.capacity-overview,.capacity-status{display:flex;align-items:center;flex-wrap:wrap;gap:8px 16px}
.space-toolbar{gap:6px}.space-toolbar :deep(.el-button+.el-button){margin-left:0}
.capacity-panel{padding:0 0 14px;margin:0;border-bottom:1px solid var(--line)}
.capacity-overview{gap:8px 28px;color:var(--muted);font-size:12px;line-height:1.7}.capacity-overview strong{margin-left:5px;color:var(--text);font-size:16px;font-weight:600;font-variant-numeric:tabular-nums}
.capacity-status{margin-top:6px;font-size:12px;line-height:1.6;color:var(--muted)}
.capacity-details{margin-top:6px;font-size:12px}.capacity-details summary{width:fit-content;color:var(--muted);cursor:pointer}.capacity-details p{margin:8px 0 0;max-width:900px;font-size:12px;line-height:1.65;overflow-wrap:anywhere}
.capacity-panel>div[role="status"] p{margin:6px 0;font-size:12px}.capacity-panel>p{margin:0;font-size:12px;line-height:1.7}
.live-top{list-style:none;margin:10px 0 0;padding:0;display:grid;gap:4px;max-width:520px}
.live-top li{display:flex;align-items:baseline;justify-content:space-between;gap:16px;padding-bottom:4px;border-bottom:1px dotted var(--line);font-size:12px;line-height:1.6;color:var(--muted)}
.live-top .live-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.live-top .live-bytes{color:var(--text);font-variant-numeric:tabular-nums;white-space:nowrap}
.space-modes{display:flex;gap:24px;margin:14px 0 0;border-bottom:1px solid var(--line)}
.space-modes button{padding:8px 0 10px;border:0;border-bottom:2px solid transparent;background:transparent;color:var(--muted);font:inherit;font-size:13px;cursor:pointer}
.space-modes button.active{border-bottom-color:var(--accent);color:var(--accent);font-weight:600}
.space-modes button:disabled,.quiet-action:disabled{opacity:.5;cursor:default}
.space-modes button:focus-visible,.quiet-action:focus-visible,.advice-heading:focus-visible,summary:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
p{color:var(--muted);font-size:13px;line-height:1.65}.space-note{font-size:12px}.advice-partial{color:var(--amber)}
.advice-intro{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:4px 14px;margin:10px 0 6px}.advice-intro p{margin:0;font-size:12px}
.visually-hidden{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
.quiet-action{padding:3px 0;border:0;background:transparent;color:var(--muted);font:inherit;font-size:12px;line-height:1.6;cursor:pointer}
.quiet-action:hover:not(:disabled){color:var(--accent)}
.advice-notice{padding:10px 14px;margin:8px 0 12px;border-left:2px solid var(--line);background:var(--panel-2)}
.advice-notice p{margin:0 0 5px;font-size:12px}.advice-notice p:last-child{margin:0}
.advice-group{margin:12px 0 20px;padding:0;border:0;background:transparent}
.advice-heading{display:flex;align-items:center;gap:8px;width:100%;padding:8px 0;border:0;background:transparent;color:var(--text);text-align:left;font:inherit;cursor:pointer}
.advice-chevron{width:13px;font-size:16px;line-height:1}.advice-heading-main{display:flex;align-items:baseline;flex-wrap:wrap;gap:5px 10px;min-width:0;flex:1}
.advice-heading-main strong{font-size:14px;font-weight:600}.advice-heading-main small,.advice-heading>b{font-size:12px;font-weight:400;color:var(--muted)}.advice-heading>b{white-space:nowrap}
.advice-list{--data-columns:minmax(235px,1.35fr) 100px minmax(235px,1.25fr) 120px;--data-min-width:770px;margin-top:0;border-radius:5px}
.directory-list{--data-columns:minmax(320px,1fr) 140px 135px 164px;--data-min-width:840px}
.space-row.data-row{display:grid;align-items:start;gap:10px 16px;padding:14px 16px;border-top:1px solid var(--line);border-bottom:0}
.space-description{min-width:0}.advice-list .data-kind{color:var(--muted)}.advice-list .data-subtitle{margin-top:4px}
.space-actions.data-actions{display:flex;flex-direction:column;align-items:flex-start;gap:5px;padding-top:0}
.space-actions.data-actions :deep(.el-button+.el-button){margin-left:0}
.directory-list .space-actions.data-actions{flex-direction:row;flex-wrap:wrap;gap:8px 6px}
.advice-evidence{min-width:0;overflow-wrap:anywhere;color:var(--text);font-size:13px;line-height:1.65}
.advice-kept{margin-top:18px;padding-top:12px;border-top:1px solid var(--line);font-size:12px}.advice-kept summary{cursor:pointer;color:var(--muted)}.advice-kept p{font-size:12px}.advice-kept-row{display:flex;align-items:start;justify-content:space-between;gap:16px;padding:12px 0;border-top:1px solid var(--line)}.advice-kept-row>div{min-width:0;overflow-wrap:anywhere}
.advice-kept-ident{display:flex;flex-direction:column;gap:4px;flex:1;min-width:0}.advice-kept-ident strong{display:block;font-size:13px;line-height:1.5;overflow-wrap:anywhere}.advice-kept-ident .data-path{display:block;white-space:normal;font-size:12px;line-height:1.6;color:var(--muted);margin:0;overflow-wrap:anywhere}.advice-kept-row>.file-action-menu{flex:0 0 auto}
.space-page .advice-action{display:inline-flex;align-items:center;justify-content:center;flex:none;width:96px;height:28px;min-height:28px;box-sizing:border-box;margin:0;padding:0 10px;border:1px solid var(--line);border-radius:5px;font:inherit;font-size:12px;font-weight:500;line-height:1;white-space:nowrap;cursor:pointer}
.space-page .advice-action--danger{color:#a63c4e;background:#fff2f4;border-color:#edd3d8}.space-page .advice-action--danger:hover:not(:disabled){color:#922f41;background:#fce7eb;border-color:#dfafb9}
.space-page .advice-action--keep{color:#47566a;background:var(--panel-2);border-color:var(--line)}.space-page .advice-action--keep:hover:not(:disabled){color:var(--text);background:#eceff3;border-color:#cbd2dc}
.space-page .advice-action--view{color:var(--accent);background:var(--accent-soft);border-color:#c7d5f4}.space-page .advice-action--view:hover:not(:disabled){color:var(--accent-hover);background:#e1e9fb;border-color:#9cb4ed}
.space-page .advice-action:disabled{opacity:.5;cursor:not-allowed}.space-page .advice-action:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.advice-list .space-row:has(>.space-actions .file-action-trigger[aria-expanded="true"]){background:#f8faff}.advice-list .space-row:has(>.space-actions .file-action-trigger[aria-expanded="true"]) .data-title{color:var(--accent)}
@media(max-width:700px){.workspace-heading{align-items:flex-start}.space-toolbar{justify-content:flex-start}.capacity-overview{gap:5px 16px}.advice-heading-main small{display:none}}
</style>
