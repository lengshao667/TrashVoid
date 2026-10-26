<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import FileActionMenu from '../components/FileActionMenu.vue'
import LocalExplainButton from '../components/LocalExplainButton.vue'
import { locatePath } from '../utils/file-actions.mjs'
import { formatBytes } from '../utils/space-summary.mjs'
import { cleanupGroupReason } from '../utils/cleanup-scan-summary.mjs'
const props = defineProps({ token: String, initialSummary: { type: Object, required: true }, scanStats: { type: Array, default: () => [] }, scanTruncations: { type: Array, default: () => [] }, readStatus: { type: Object, default: null }, ruleAudit: { type: Object, default: null }, partial: Boolean })
const emit = defineEmits(['done', 'back', 'busy-change'])
const api = window.trashVoidAPI
const summary = ref(props.initialSummary), selection = ref({ groups: props.initialSummary.groups.filter(group => group.risk === 'safe').map(group => group.key), included: [], excluded: [] })
const dialog = ref(false), expanded = ref(new Set()), pages = ref({}), rows = ref({}), cleaning = ref(false), confirming = ref(false), refreshing = ref(false), error = ref(''), progress = ref({ completed: 0, total: 0 })
let revision = 0, disposed = false
const fileGroups = new Map()
const ignoredFiles = new Map(), exclusions = ref([]), exclusionDialog = ref(false)
const selectionCopy = () => ({ ...JSON.parse(JSON.stringify(selection.value)), excluded: [...new Set([...selection.value.excluded, ...ignoredFiles.keys()])] })
const locked = computed(() => cleaning.value || confirming.value)
const selectedGroups = computed(() => summary.value.groups.filter(group => group.selectedCount > 0))
// Group labels come from the same rule table as the scan rows, so the reason can
// sit directly under the group while choosing instead of hiding in the scan details.
const groupReasons = computed(() => {
  const map = new Map()
  for (const row of props.scanStats || []) {
    const key = row.ruleLabel || row.ruleId
    if (!key || map.has(key)) continue
    const reason = cleanupGroupReason(row)
    if (reason) map.set(key, reason)
  }
  return map
})
const reasonFor = group => groupReasons.value.get(group.label) || ''
const stop = api?.onCleanupProgress?.(value => { if (cleaning.value) progress.value = value })
onBeforeUnmount(() => { disposed = true; stop?.() })
function selected(item) { return !ignoredFiles.has(item.id) && !selection.value.excluded.includes(item.id) && (selection.value.groups.includes(item.bucket) || selection.value.included.includes(item.id)) }
async function fetchPage(group, mode = 'main', page = 1) {
  const key = mode + ':' + group.key, version = revision
  pages.value[key] = page
  try {
    const result = await api.indexedCleanupPage(props.token, group.key, (page - 1) * 40, selectionCopy(), mode === 'main')
    if (!disposed && version === revision) {
      if (!result.items.length && page > 1 && mode === 'main') { await fetchPage(group, mode, page - 1); return }
      rows.value[key] = result.items
      for (const item of result.items) fileGroups.set(item.id, group.key)
    }
  } catch (e) { error.value = e.message || '文件这一页未能读取。' }
}
async function refresh() {
  const version = ++revision; refreshing.value = true
  try {
    const value = await api.indexedCleanupSummary(props.token, selectionCopy())
    if (disposed || version !== revision) return
    summary.value = value
    for (const group of value.groups) for (const mode of ['main', 'choice']) if (expanded.value.has(mode + ':' + group.key)) await fetchPage(group, mode, pages.value[mode + ':' + group.key] || 1)
  } catch (e) { error.value = e.message || '清理选择未能更新。' }
  finally { if (version === revision) refreshing.value = false }
}
function toggle(group, mode = 'main') {
  const key = mode + ':' + group.key, next = new Set(expanded.value)
  if (next.has(key)) next.delete(key)
  else { next.add(key); fetchPage(group, mode, pages.value[key] || 1) }
  expanded.value = next
}
function chooseGroup(group, value) {
  const set = new Set(selection.value.groups)
  value ? set.add(group.key) : set.delete(group.key)
  selection.value.groups = [...set]
  selection.value.included = selection.value.included.filter(id => fileGroups.get(id) !== group.key)
  selection.value.excluded = selection.value.excluded.filter(id => fileGroups.get(id) !== group.key)
  refresh()
}
function chooseFile(item, value) {
  if (ignoredFiles.has(item.id)) return
  selection.value.included = selection.value.included.filter(id => id !== item.id)
  selection.value.excluded = selection.value.excluded.filter(id => id !== item.id)
  if (value) selection.value.included.push(item.id)
  else selection.value.excluded.push(item.id)
  refresh()
}
function preset(safe) { selection.value = { groups: safe ? summary.value.groups.filter(group => group.risk === 'safe').map(group => group.key) : [], included: [], excluded: [] }; refresh() }
async function ignore(item) {
  if (locked.value) return
  try { await ElMessageBox.confirm(`以后清理时跳过“${item.name}”。可在忽略清单恢复，不会删除这个文件。`, '以后忽略这个项目', { confirmButtonText: '加入忽略清单', cancelButtonText: '取消' }) }
  catch { return }
  try { exclusions.value = await api.addCleanupExclusion(item.path); ignoredFiles.set(item.id, item.path); await refresh(); ElMessage.success('已加入忽略清单。') }
  catch (e) { error.value = e.message || '加入忽略清单失败。' }
}
async function manageIgnored() {
  try { exclusions.value = await api.listCleanupExclusions(); exclusionDialog.value = true }
  catch (e) { error.value = e.message || '忽略清单未能读取。' }
}
async function restoreIgnored(item) {
  try {
    exclusions.value = await api.removeCleanupExclusion(item.path)
    for (const [id, target] of ignoredFiles) if (target === item.path) ignoredFiles.delete(id)
    await refresh(); ElMessage.success('已恢复显示。之前扫描未列出的文件，需要重新扫描才能显示。')
  } catch (e) { error.value = e.message || '恢复显示失败。' }
}
async function clean() {
  if (locked.value || refreshing.value || !summary.value.total) return
  confirming.value = true; emit('busy-change', true)
  const value = JSON.stringify(selectionCopy()), token = props.token, caution = summary.value.cautionCount > 0
  try {
    if (caution) await ElMessageBox.confirm(`本次包含 ${summary.value.cautionCount} 个需确认文件。请确认已不需要对应缓存或旧故障记录，文件将移入回收站。`, '确认清理需确认项目', { confirmButtonText: '确认放入回收站', cancelButtonText: '返回检查', type: 'warning' })
    if (disposed || token !== props.token || value !== JSON.stringify(selectionCopy())) return
    confirming.value = false; cleaning.value = true
    progress.value = { completed: 0, total: summary.value.total }
    const result = await api.cleanupIndexed(token, JSON.parse(value), caution)
    if (!disposed) emit('done', result)
  } catch (e) { if (e !== 'cancel' && e !== 'close') error.value = e.message || '清理未能完成，请重新扫描后再试。' }
  finally { confirming.value = false; cleaning.value = false; emit('busy-change', false) }
}
</script>
<template>
  <main class="cleanup-page workspace-page">
    <header class="workspace-heading"><h1>清理清单</h1><div><el-button :disabled="locked" @click="$emit('back')">返回空间清理</el-button><el-button :disabled="locked" @click="dialog = true">调整项目</el-button></div></header>
    <p v-if="error" class="cleanup-error" role="alert">{{ error }}</p>
    <section class="cleanup-plan" aria-label="本次将处理的文件">
      <article v-for="group in selectedGroups" :key="group.key" class="cleanup-plan-bucket">
        <div class="plan-bucket-head"><button class="plan-toggle" :aria-expanded="expanded.has('main:' + group.key)" @click="toggle(group)">{{ expanded.has('main:' + group.key) ? '▾' : '▸' }} {{ group.label }}</button><span>{{ group.selectedCount }} 个文件 · {{ formatBytes(group.selectedBytes) }}</span><el-button size="small" text :disabled="locked" @click="chooseGroup(group, false)">本次保留</el-button></div>
        <div v-if="expanded.has('main:' + group.key)" class="data-table readable-table plan-files">
          <div class="data-head"><span>文件名及位置</span><span>大小</span><span>操作</span></div>
          <div v-for="item in rows['main:' + group.key] || []" :key="item.id" class="cleanup-item data-row">
            <div class="data-cell"><LocalExplainButton class="data-title" :path="item.path" :label="item.name" as-title /><span class="data-path">{{ item.path }}</span></div><strong class="data-size">{{ formatBytes(item.bytes) }}</strong>
            <div class="data-actions"><FileActionMenu :context="item.name"><el-button :disabled="locked" @click="chooseFile(item, false)">本次保留</el-button><el-button @click="locatePath(item.path)">位置</el-button><LocalExplainButton :path="item.path" label="识别" /><el-button v-if="api?.addCleanupExclusion" :disabled="locked" @click="ignore(item)">以后忽略</el-button></FileActionMenu></div>
          </div>
          <el-pagination v-if="group.selectedCount > 40" :current-page="pages['main:' + group.key] || 1" small :page-size="40" :total="group.selectedCount" layout="prev, pager, next" :disabled="locked" @current-change="fetchPage(group, 'main', $event)" />
        </div>
      </article>
      <div v-if="!selectedGroups.length" class="workspace-empty">本次没有选择要清理的文件，可在“调整项目”中查看。</div>
    </section>
    <footer class="cleanup-bar"><div><strong>将处理 {{ summary.total }} 个文件 · {{ formatBytes(summary.bytes) }}</strong><small>文件将移入回收站，清空后才会释放相应空间。</small><span v-if="cleaning">正在处理 {{ progress.completed }} / {{ progress.total }}</span></div><el-button type="primary" :disabled="!summary.total || locked || refreshing" :loading="cleaning" @click="clean">确认清理</el-button></footer>
    <el-dialog v-model="dialog" title="调整本次清理" width="min(920px, 94vw)" :close-on-click-modal="!locked" :show-close="!locked">
      <div class="choice-tools"><el-button :disabled="locked" @click="preset(true)">只选低风险</el-button><el-button :disabled="locked" @click="preset(false)">清空选择</el-button><el-button v-if="api?.listCleanupExclusions" :disabled="locked" @click="manageIgnored">管理忽略项</el-button></div>
      <p class="choice-note">勾选的项目在确认清理后会移入回收站，随时可以从回收站恢复；清空回收站之后才真正释放磁盘空间。没有勾选的项目不会被处理。</p>
      <section v-for="group in summary.groups" :key="group.key" class="choice-bucket">
        <div class="choice-bucket-head"><el-checkbox :model-value="selection.groups.includes(group.key)" :disabled="locked" @change="chooseGroup(group, $event)">选择本组</el-checkbox><strong>{{ group.label }}</strong><span>{{ group.risk === 'caution' ? '需确认' : '低风险缓存' }} · {{ group.count }} 个文件</span><el-button size="small" text @click="toggle(group, 'choice')">查看文件</el-button></div>
        <p v-if="reasonFor(group)" class="choice-reason">{{ reasonFor(group) }}</p>
        <template v-if="expanded.has('choice:' + group.key)"><div v-for="item in rows['choice:' + group.key] || []" :key="item.id" class="choice-file"><el-checkbox :model-value="selected(item)" :disabled="locked" :aria-label="'选择 ' + item.name" @change="chooseFile(item, $event)"/><div><strong>{{ item.name }}</strong><small>{{ item.path }}</small></div><span>{{ formatBytes(item.bytes) }}</span></div><el-pagination v-if="group.count > 40" :current-page="pages['choice:' + group.key] || 1" small :page-size="40" :total="group.count" layout="prev, pager, next" :disabled="locked" @current-change="fetchPage(group, 'choice', $event)" /></template>
      </section>
      <template #footer><el-button type="primary" :disabled="refreshing || locked" @click="dialog = false">完成调整</el-button></template>
    </el-dialog>
    <el-dialog v-model="exclusionDialog" title="忽略清单" width="min(620px, 94vw)">
      <p v-if="!exclusions.length">还没有忽略任何项目。</p>
      <div v-for="item in exclusions" :key="item.path" class="choice-file"><span></span><span class="data-path">{{ item.path }}</span><el-button size="small" :disabled="locked" @click="restoreIgnored(item)">恢复显示</el-button></div>
    </el-dialog>
  </main>
</template>
<style scoped>
.choice-file{line-height:1.6}
.cleanup-plan{border:1px solid var(--line);border-radius:6px;overflow:hidden;background:var(--panel);margin-bottom:20px}.cleanup-plan-bucket+.cleanup-plan-bucket{border-top:1px solid var(--line)}.plan-bucket-head{padding:12px 16px;background:var(--panel-2);display:flex;align-items:center;gap:14px;flex-wrap:wrap;font-size:13px}.plan-toggle{flex:1;min-width:180px;border:0;background:none;text-align:left;font:inherit;font-weight:600;color:var(--text);cursor:pointer}.plan-files{--data-columns:minmax(240px,1fr) 100px 140px;--data-min-width:500px;border:0;border-radius:0}.cleanup-bar{position:sticky;bottom:12px;margin-top:auto;display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;padding:14px 18px;background:var(--panel);border:1px solid var(--line);border-radius:6px;font-size:13px}.cleanup-bar small,.cleanup-bar span{display:block;font-size:12px;line-height:1.7;color:var(--muted)}.cleanup-error{font-size:13px;color:var(--red);overflow-wrap:anywhere}.choice-tools{display:flex;gap:8px}.choice-note{margin:10px 0 0;font-size:12px;line-height:1.7;color:var(--muted);overflow-wrap:anywhere}.choice-bucket{padding:14px 0;border-top:1px solid var(--line);margin-top:10px}.choice-bucket-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:13px}.choice-bucket-head strong{flex:1}.choice-bucket-head>span{font-size:12px;color:var(--muted)}.choice-reason{margin:6px 0 0;padding-left:28px;font-size:12px;line-height:1.7;color:var(--muted);overflow-wrap:anywhere}.choice-file{display:grid;grid-template-columns:24px minmax(0,1fr) 80px;gap:10px;padding:10px 0;border-top:1px solid var(--line);font-size:13px;align-items:start}.choice-file strong,.choice-file small{display:block;line-height:1.6;overflow-wrap:anywhere}.choice-file small{font-size:11px;color:var(--muted)}.plan-toggle:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.el-pagination{padding:10px 12px}
</style>
