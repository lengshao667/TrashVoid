<script setup>
import { locatePath } from '../utils/file-actions.mjs'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import LocalExplainButton from '../components/LocalExplainButton.vue'
import FileActionMenu from '../components/FileActionMenu.vue'
import GuideCallout from '../components/GuideCallout.vue'
import { cleanupCandidates } from '../utils/cleanup-selection.mjs'
import { summarizeCleanup, formatBytes, itemBytes } from '../utils/space-summary.mjs'
import { handlingText } from '../utils/core-explanation.mjs'

const props = defineProps({
  groups: { type: Array, required: true },
  scanTruncations: { type: Array, default: () => [] },
  ruleAudit: { type: Object, default: null },
  scanStats: { type: Array, default: () => [] },
  readStatus: { type: Object, default: null },
  partial: Boolean,
  ruleError: { type: String, default: null },
  scanToken: { type: String, default: null },
  quickMode: { type: Boolean, default: false },
  guideActive: { type: Boolean, default: false },
  guideStep: { type: String, default: 'cleanup' }
})
const emit = defineEmits(['done', 'exclude', 'back', 'guide-next', 'guide-exit'])
const api = window.trashVoidAPI
const selected = ref([])
const deleting = ref(false)
const confirming = ref(false)
const locked = computed(() => deleting.value || confirming.value)
const errorMessage = ref('')
const selectionDialogOpen = ref(false)
const expandedBuckets = ref(new Set())
const filePages = ref({})
const FILE_PAGE_SIZE = 40
function filePage(bucket, prefix = '') {
  return Math.min(filePages.value[prefix + bucket.key] || 1, Math.max(1, Math.ceil(bucket.items.length / FILE_PAGE_SIZE)))
}
function visibleFiles(bucket, prefix = '') {
  const start = (filePage(bucket, prefix) - 1) * FILE_PAGE_SIZE
  return bucket.items.slice(start, start + FILE_PAGE_SIZE)
}
const cleanupProgress = ref({ completed: 0, total: 0, name: '' })
const exclusionDialogOpen = ref(false)
const exclusions = ref([])
const exclusionsLoading = ref(false)
const desktopExclusionsAvailable = Boolean(api?.addCleanupExclusion)
const isElectronRuntime = /Electron/i.test(navigator.userAgent)
let stopCleanupProgress
const candidates = computed(() => props.ruleError ? [] : cleanupCandidates(props.groups, { quickMode: props.quickMode }))
const safeItems = computed(() => candidates.value.filter(item => item.risk === 'safe'))
const selectedItems = computed(() => {
  const ids = new Set(selected.value)
  return candidates.value.filter(item => ids.has(item.id))
})
const selectedBytes = computed(() => selectedItems.value.reduce((sum, item) => sum + itemBytes(item), 0))
const pendingBuckets = computed(() => summarizeCleanup([{ key: 'selected', items: selectedItems.value }]))
const choiceGroups = computed(() => ['safe', 'caution'].map(risk => ({
  key: risk, title: risk === 'safe' ? '低风险缓存' : '需确认项目',
  buckets: summarizeCleanup([{ key: risk, items: candidates.value.filter(item => item.risk === risk) }])
})).filter(group => group.buckets.length))
const cleanupPercent = computed(() => cleanupProgress.value.total > 0
  ? Math.min(100, Math.round(cleanupProgress.value.completed / cleanupProgress.value.total * 100)) : 0)

function selectSafe() { if (!locked.value) selected.value = safeItems.value.map(item => item.id) }
function clearSelection() { if (!locked.value) selected.value = [] }
async function selectCaution() {
  if (locked.value) return
  const caution = candidates.value.filter(item => item.risk === 'caution')
  if (!caution.length) return
  try {
    await ElMessageBox.confirm(
      `这 ${caution.length} 个文件属于需确认项目。清理后相关软件或游戏下次打开时可能需要重新缓存，正在使用或正在写入的文件会自动跳过。`,
      '把需确认的也勾上',
      { confirmButtonText: '勾上这些', cancelButtonText: '再看看', type: 'warning' }
    )
  } catch { return }
  selected.value = [...new Set([...selected.value, ...caution.map(item => item.id)])]
}
// Groups the scan deliberately held back, so the review dialog can show the reason next to the
// rule's own "what happens after deleting" wording instead of only a count in the scan details.
const deferredGroups = computed(() => props.scanStats.map(row => {
  const num = value => Number.isSafeInteger(value) && value > 0 ? value : 0
  const reasons = []
  const extraPreserved = num(row.preservedFiles) - num(row.ignoredFiles)
  if (extraPreserved > 0) reasons.push(`${extraPreserved} 个用途需要保留或仍未确认`)
  if (num(row.tooNewFiles)) reasons.push(`${num(row.tooNewFiles)} 个还没到保留期限`)
  if (num(row.excludedByPattern)) reasons.push(`${num(row.excludedByPattern)} 个名称或目录结构不符合规则`)
  if (num(row.unreadableCount)) reasons.push(`${num(row.unreadableCount)} 个位置读不到（可能需要管理员权限）`)
  if (num(row.matchedFiles) > 0 || num(row.eligibleFiles) > 0) {
    if (row.softwareRunning) reasons.push('相关软件正在运行，关掉再扫一次就能清理')
    if (row.servicesRunning) reasons.push('相关服务还没确认停止')
    if (['unknown', 'out-of-range'].includes(row.ruleCompatibilityStatus)) reasons.push('软件版本没通过核对')
  }
  return { key: row.ruleId || row.root, label: row.ruleLabel || row.ruleId || row.root, reasons, result: row.ruleResult || null }
}).filter(row => row.reasons.length))
function keepItems(items) {
  if (locked.value) return
  const ids = new Set(items.map(item => item.id))
  selected.value = selected.value.filter(id => !ids.has(id))
}
function toggleBucket(bucket, checked) {
  if (locked.value) return
  if (checked) selected.value = [...new Set([...selected.value, ...bucket.items.map(item => item.id)])]
  else keepItems(bucket.items)
}
function bucketSelected(bucket) {
  const ids = new Set(selected.value)
  return bucket.items.filter(item => ids.has(item.id)).length
}
function toggleDetails(key) {
  const expanded = new Set(expandedBuckets.value)
  if (expanded.has(key)) expanded.delete(key)
  else expanded.add(key)
  expandedBuckets.value = expanded
}
function selectSafeFromGuide() { selectSafe(); emit('guide-next', 'finish') }
function openItemLocation(item) { return locatePath(item.path) }

onMounted(() => {
  selectSafe()
  stopCleanupProgress = api?.onCleanupProgress?.(progress => {
    if (!deleting.value) return
    cleanupProgress.value = { completed: Number(progress?.completed) || 0,
      total: Number(progress?.total) || selectedItems.value.length, name: String(progress?.name || '') }
  })
})
onBeforeUnmount(() => stopCleanupProgress?.())

async function openExclusionManager() {
  exclusionDialogOpen.value = true; exclusionsLoading.value = true
  try { exclusions.value = await api.listCleanupExclusions() }
  catch { ElMessage.error('暂时无法读取忽略清单。') }
  finally { exclusionsLoading.value = false }
}
async function excludeItem(item) {
  if (locked.value) return
  try {
    await ElMessageBox.confirm('以后扫描时不再显示“' + item.name + '”。可从忽略清单恢复。',
      '以后忽略这个项目', { confirmButtonText: '加入忽略清单', cancelButtonText: '取消', type: 'warning' })
  } catch { return }
  try {
    exclusions.value = await api.addCleanupExclusion(item.path)
    keepItems([item]); emit('exclude', item.id); ElMessage.success('已加入忽略清单。')
  } catch { ElMessage.error('加入忽略清单失败，请稍后再试。') }
}
async function restoreExclusion(item) {
  try { exclusions.value = await api.removeCleanupExclusion(item.path); ElMessage.success('已恢复，重新扫描后会再次显示。') }
  catch { ElMessage.error('恢复失败，请稍后再试。') }
}

async function submit() {
  if (locked.value || !selectedItems.value.length || props.ruleError) return
  const plan = selectedItems.value.slice(), token = props.scanToken
  const ids = plan.map(item => item.id)
  errorMessage.value = ''; confirming.value = true
  try {
    if (isElectronRuntime && (!api?.cleanup || !token)) {
      errorMessage.value = '当前扫描结果不能用于清理，请返回后重新扫描。'; return
    }
    const cautionCount = plan.filter(item => item.risk === 'caution').length
    let allowCaution = false
    if (cautionCount) {
      await ElMessageBox.confirm('本次包含 ' + cautionCount + ' 个需确认项目。请看清文件位置和删除后会怎样，确认不再需要后再放入回收站。',
        '确认清理需确认项目', { type: 'warning', confirmButtonText: '确认放入回收站', cancelButtonText: '返回检查' })
      allowCaution = true
    }
    const current = new Map(candidates.value.map(item => [item.id, item]))
    if (token !== props.scanToken || plan.some(item => {
      const latest = current.get(item.id)
      return !latest || latest.path !== item.path || latest.risk !== item.risk
    })) { errorMessage.value = '确认期间清单发生变化，请重新查看后再清理。'; return }
    if (!api?.cleanup || !token) {
      emit('done', { bytes: plan.reduce((sum, item) => sum + itemBytes(item), 0), count: plan.length,
        results: plan.map(item => ({ id: item.id, name: item.name, path: item.path, status: 'trashed', count: 1, bytes: itemBytes(item) })) })
      return
    }
    deleting.value = true; cleanupProgress.value = { completed: 0, total: ids.length, name: '' }
    const result = await api.cleanup(token, ids, allowCaution)
    if (result.status === 'expired') { errorMessage.value = '这份扫描结果已经过期，请返回重新扫描后再清理。'; return }
    if (result.status === 'error' && !result.results?.length) { errorMessage.value = result.message || '清理没有完成，请稍后再试。'; return }
    emit('done', { bytes: result.bytes, count: result.count, failed: result.failed || 0,
      results: Array.isArray(result.results) ? result.results : [], restoreToken: result.restoreToken || null, restoreCount: Number(result.restoreCount) || 0, diskSpaceChange: result.diskSpaceChange || null })
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') errorMessage.value = '清理没有完成，请检查回收站权限后再试。'
  } finally { confirming.value = false; deleting.value = false }
}
</script>

<template>
  <main class="cleanup-page workspace-page">
    <header class="cleanup-head workspace-heading">
      <h1>清理清单</h1>
      <div class="cleanup-head-actions">
        <el-button :disabled="locked" @click="$emit('back')">返回空间清理</el-button>
        <el-button :disabled="locked" @click="selectionDialogOpen = true">调整项目</el-button>
      </div>
    </header>
    <p v-if="ruleError" class="cleanup-error" role="alert">清理规则未能正常加载，请返回重新扫描。{{ ruleError }}</p>
    <GuideCallout v-if="!quickMode && guideActive && guideStep === 'cleanup'" :step="4"
      title="核对本次清理清单" description="已选好低风险缓存。可展开查看文件和位置，或用“调整项目”更改本次选择。"
      action-label="确认清单，继续指引" @next="selectSafeFromGuide" @exit="$emit('guide-exit')" />
    <GuideCallout v-else-if="!quickMode && guideActive && guideStep === 'finish'" :step="4"
      title="新手演练完成" description="只有点击“确认清理”后，清单中的文件才会移入回收站。"
      action-label="结束指引，自己操作" @next="$emit('guide-exit')" @exit="$emit('guide-exit')" />

    <section class="cleanup-plan" :class="{ 'workspace-empty': !pendingBuckets.length }" aria-label="本次将处理的文件">
      <article v-for="bucket in pendingBuckets" :key="bucket.key" class="cleanup-plan-bucket">
        <div class="plan-bucket-head">
          <button type="button" class="plan-toggle" :aria-expanded="expandedBuckets.has(bucket.key)" @click="toggleDetails(bucket.key)">
            <span aria-hidden="true">{{ expandedBuckets.has(bucket.key) ? '▾' : '▸' }}</span><strong>{{ bucket.name }}</strong>
          </button>
          <span class="plan-count">{{ bucket.items.length }} 个文件</span><strong class="plan-size">{{ formatBytes(bucket.bytes) }}</strong>
          <el-button size="small" text :disabled="locked" @click="keepItems(bucket.items)">本次保留</el-button>
        </div>
        <div v-if="expandedBuckets.has(bucket.key)" class="plan-files data-table readable-table">
          <div class="data-head"><span>文件名及位置</span><span>大小</span><span>操作</span></div>
          <div v-for="item in visibleFiles(bucket)" :key="item.id" class="cleanup-item data-row">
            <div class="data-cell"><LocalExplainButton class="data-title" :path="item.path" :label="item.name" as-title /><span class="data-path">{{ item.path }}</span></div>
            <strong class="data-size">{{ formatBytes(itemBytes(item)) }}</strong>
            <div class="data-actions"><FileActionMenu :context="item.name"><el-button size="small" @click="openItemLocation(item)">位置</el-button><el-button size="small" text :disabled="locked" @click="keepItems([item])">本次保留</el-button></FileActionMenu></div>
          </div>
          <el-pagination v-if="bucket.items.length > FILE_PAGE_SIZE" class="cleanup-pagination" small :page-size="FILE_PAGE_SIZE" :total="bucket.items.length" :current-page="filePage(bucket)" layout="prev, pager, next" @current-change="filePages[bucket.key] = $event" />
        </div>
      </article>
      <el-empty v-if="!pendingBuckets.length" :image-size="80" description="本次没有待处理文件，可通过“调整项目”选择" />
    </section>
    <p v-if="errorMessage" class="cleanup-error" role="alert">{{ errorMessage }}</p>
    <footer class="cleanup-bar">
      <div v-if="deleting" class="cleanup-progress" role="status">
        <span>正在放入回收站：{{ cleanupProgress.completed }} / {{ cleanupProgress.total }} 个文件</span>
        <el-progress :percentage="cleanupPercent" :show-text="false" />
        <small>{{ cleanupProgress.name || '正在准备清理…' }}</small>
      </div>
      <span v-else>将处理 {{ selectedItems.length }} 个文件 · {{ formatBytes(selectedBytes) }}</span>
      <small class="choice-note">文件将移入回收站；清空后才会释放相应空间。</small>
      <el-button class="cleanup-submit" type="primary" :loading="deleting" :disabled="!selectedItems.length || locked || !!ruleError" @click="submit">确认清理</el-button>
    </footer>

    <el-dialog v-model="selectionDialogOpen" title="调整本次清理" width="min(840px, 94vw)" destroy-on-close :close-on-click-modal="!locked" :close-on-press-escape="!locked">
      <p class="choice-note">勾选的文件会进入本次清单，点击“确认清理”后才会处理。</p>
      <div class="choice-tools"><el-button size="small" :disabled="locked" @click="selectSafe">只选低风险</el-button><el-button size="small" :disabled="locked || !candidates.some(item => item.risk === 'caution')" @click="selectCaution">连需确认的也勾上</el-button><el-button size="small" :disabled="locked" @click="clearSelection">清空选择</el-button><el-button v-if="desktopExclusionsAvailable" size="small" :disabled="locked" @click="openExclusionManager">管理忽略项</el-button></div>
      <section v-for="group in choiceGroups" :key="group.key" class="choice-group">
        <h3>{{ group.title }}</h3>
        <p v-if="group.key === 'caution'" class="choice-note">这些项目需要主动勾选，并在清理前再次确认。</p>
        <div v-for="bucket in group.buckets" :key="bucket.key" class="choice-bucket">
          <div class="choice-bucket-head"><el-checkbox :disabled="locked" :model-value="bucketSelected(bucket) === bucket.items.length" :indeterminate="bucketSelected(bucket) > 0 && bucketSelected(bucket) < bucket.items.length" @change="toggleBucket(bucket, $event)">选择本组</el-checkbox><strong>{{ bucket.name }}</strong><span>{{ bucket.items.length }} 个文件 · {{ formatBytes(bucket.bytes) }}</span></div>
          <p class="choice-note">{{ bucket.summary }}</p>
          <p v-if="bucket.handling" class="choice-note">{{ bucket.handling }}</p>
          <details><summary>查看文件和处理影响</summary>
            <el-checkbox-group v-model="selected" class="choice-files">
              <div v-for="item in visibleFiles(bucket, 'choice:')" :key="item.id" class="choice-file">
                <el-checkbox :value="item.id" :disabled="locked" :aria-label="'选择 ' + item.name" />
                <div><LocalExplainButton :path="item.path" :label="item.name" as-title /><small>{{ item.path }}</small><small v-if="item.risk === 'caution' && !bucket.handling">{{ handlingText(item) }}</small></div>
                <span>{{ formatBytes(itemBytes(item)) }}</span>
                <div><FileActionMenu :context="item.name"><el-button size="small" @click="openItemLocation(item)">位置</el-button><LocalExplainButton :path="item.path" /><el-button v-if="desktopExclusionsAvailable" size="small" :disabled="locked" @click="excludeItem(item)">以后忽略</el-button></FileActionMenu></div>
              </div>
            </el-checkbox-group>
            <el-pagination v-if="bucket.items.length > FILE_PAGE_SIZE" class="cleanup-pagination" small :page-size="FILE_PAGE_SIZE" :total="bucket.items.length" :current-page="filePage(bucket, 'choice:')" layout="prev, pager, next" @current-change="filePages['choice:' + bucket.key] = $event" />
          </details>
        </div>
      </section>
      <section v-if="deferredGroups.length" class="choice-group">
        <h3>暂时不能清理</h3>
        <p class="choice-note">这些项目被规则挡住了，不能勾选。下面写清原因和删掉会怎样，方便你判断要不要处理之后再扫一次。</p>
        <div v-for="row in deferredGroups" :key="row.key" class="choice-bucket">
          <div class="choice-bucket-head"><strong>{{ row.label }}</strong><span>{{ row.reasons.length }} 项原因</span></div>
          <p class="choice-note">{{ row.reasons.join('，') }}。</p>
          <p v-if="row.result" class="choice-note">删掉会怎样：{{ row.result }}</p>
        </div>
      </section>
      <el-empty v-if="!choiceGroups.length" description="本次未扫描到可处理的文件" />
      <template #footer><el-button type="primary" :disabled="locked" @click="selectionDialogOpen = false">完成调整</el-button></template>
    </el-dialog>
    <el-dialog v-model="exclusionDialogOpen" title="忽略清单" width="min(620px, 94vw)">
      <p class="choice-note">恢复后需要重新扫描，项目才会再次显示。</p>
      <el-skeleton v-if="exclusionsLoading" :rows="3" animated />
      <el-empty v-else-if="!exclusions.length" description="还没有忽略任何项目" />
      <div v-for="item in exclusions" :key="item.path" class="exclusion-item"><span>{{ item.path }}</span><el-button size="small" @click="restoreExclusion(item)">恢复显示</el-button></div>
    </el-dialog>
  </main>
</template>

<style scoped>
.choice-file{font-size:13px;line-height:1.6}
.cleanup-head-actions,.choice-tools{display:flex;flex-wrap:wrap;gap:8px}.cleanup-summary{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin:0 0 14px;font-size:14px}.cleanup-summary details{font-size:12px;color:#7b6527}.cleanup-summary p{font-size:12px}.cleanup-plan{margin-bottom:22px;border:1px solid #d8e6e1;border-radius:10px;overflow:hidden;background:white}.cleanup-plan-bucket+.cleanup-plan-bucket{border-top:1px solid #d8e6e1}.plan-bucket-head{display:grid;grid-template-columns:minmax(200px,1fr) 95px 110px 95px;align-items:center;gap:16px;padding:13px 16px;background:#edf8f3}.plan-toggle{display:flex;gap:10px;align-items:center;border:0;padding:4px 0;background:none;color:#236d58;cursor:pointer;text-align:left;font:inherit;min-width:0}.plan-toggle strong{overflow-wrap:anywhere;font-size:14px}.plan-count,.plan-size{font-size:13px;text-align:right}.plan-toggle:focus-visible,summary:focus-visible{outline:3px solid #86c5ea;outline-offset:2px}.plan-files{--data-columns:minmax(240px,1fr) 110px 190px;--data-min-width:580px;border:0;border-radius:0}.load-more{margin:12px 16px}.cleanup-bar{position:sticky;bottom:12px;display:flex;align-items:center;justify-content:space-between;gap:18px;margin-top:auto;padding:14px 18px;border:1px solid #d6e6df;border-radius:10px;background:#fff;z-index:2;font-size:14px}.cleanup-progress{flex:1;display:grid;gap:5px;min-width:0}.cleanup-progress small{color:#63758b;font-size:12px;overflow-wrap:anywhere}.cleanup-error{padding:10px 12px;background:#fff0ef;color:#a33535;border-radius:8px;overflow-wrap:anywhere;font-size:13px}.choice-note{color:#63758b;font-size:12px;line-height:1.7;overflow-wrap:anywhere}.choice-group h3{font-size:15px;margin:20px 0 10px}.choice-bucket{padding:12px 0;border-top:1px solid #e1e8ef}.choice-bucket-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.choice-bucket-head strong{flex:1}.choice-bucket-head>span{font-size:12px;color:#63758b}.choice-bucket summary{font-size:12px;color:#3974a1;cursor:pointer;margin-bottom:8px}.choice-file{display:grid;grid-template-columns:24px minmax(160px,1fr) 85px 160px;gap:10px;align-items:start;padding:10px 0;border-top:1px solid #e4eaf0}.choice-file strong{font-size:13px}.choice-file small{display:block;font-size:11px;line-height:1.6;color:#63758b;overflow-wrap:anywhere}.choice-file>span{font-size:12px}.choice-file>div:last-child{display:flex;flex-wrap:wrap;gap:6px}.exclusion-item{display:flex;align-items:center;gap:12px;justify-content:space-between;margin:10px 0;font-size:12px;overflow-wrap:anywhere}@media(max-width:700px){.cleanup-summary{flex-wrap:wrap}.plan-bucket-head{grid-template-columns:1fr auto auto;gap:8px}.plan-toggle{grid-column:1/-1}.plan-count{text-align:left}.choice-file{grid-template-columns:24px minmax(0,1fr) 75px}.choice-file>div:last-child{grid-column:2/-1}.cleanup-bar{padding:12px;flex-wrap:wrap;gap:10px}}
.choice-file{line-height:1.6}.choice-file>div{min-width:0}.choice-file strong{display:block;line-height:1.55;overflow-wrap:anywhere}.choice-file>span{white-space:nowrap}.choice-file .el-checkbox{margin-right:0}.choice-file>div:last-child .el-button{margin-left:0}
</style>
<style scoped>
.cleanup-page{color:var(--text)}.cleanup-head h1{font-size:22px}.cleanup-plan,.cleanup-plan-bucket+.cleanup-plan-bucket{border-color:var(--line)}.plan-bucket-head{background:var(--panel-2)}.plan-toggle{color:var(--text)}
</style>
