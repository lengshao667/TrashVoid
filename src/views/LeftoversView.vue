<script setup>
import { locatePath } from '../utils/file-actions.mjs'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import UninstallResiduePanel from '../components/UninstallResiduePanel.vue'
import FileActionMenu from '../components/FileActionMenu.vue'
import ScanProgress from '../components/ScanProgress.vue'
import { scanRoot } from '../utils/scan-root.mjs'
import { formatBytes } from '../utils/space-summary.mjs'

const props = defineProps({ focusId: { type: String, default: '' }, drive: { type: String, default: 'C:' } })
const emit = defineEmits(['busy-change', 'changed'])
const api = window.trashVoidAPI
const records = ref([]), historyWarnings = ref([]), loading = ref(false), historyError = ref('')
const selectedId = ref(''), preview = ref(null), checking = ref(false), inspectError = ref(''), cleaning = ref(false)
const scanning = ref(false), oldResult = ref(null), scanError = ref('')
const scanScope = ref(scanRoot(props.drive))
const oldPage = ref(1)
watch(() => props.drive, () => { scanScope.value = scanRoot(props.drive) })
watch(scanScope, () => { oldResult.value = null; scanError.value = ''; oldPage.value = 1 })
let historyRequest = 0, inspectRequest = 0, scanRequest = 0
const oldGroups = computed(() => {
  const grouped = new Map()
  for (const item of oldResult.value?.items || []) {
    if (!grouped.has(item.owner)) grouped.set(item.owner, { owner: item.owner, items: [], bytes: 0, partial: false })
    const group = grouped.get(item.owner)
    group.items.push(item); group.bytes += item.bytes || 0; group.partial ||= item.partial
  }
  return [...grouped.values()].sort((a, b) => b.bytes - a.bytes)
})
const visibleOldGroups = computed(() => oldGroups.value.slice((oldPage.value - 1) * 20, oldPage.value * 20))
const message = (error, fallback) => String(error?.message || fallback).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
const date = value => new Date(value).toLocaleDateString('zh-CN')
async function loadHistory() {
  if (cleaning.value || checking.value) return
  const request = ++historyRequest
  loading.value = true; historyError.value = ''
  try {
    if (!api?.uninstallResidueHistory) throw new Error('请在更新后的 TV 桌面版中检查卸载残留。')
    const result = await api.uninstallResidueHistory()
    if (request !== historyRequest) return
    records.value = result.records || []; historyWarnings.value = result.warnings || []
  } catch (error) { if (request === historyRequest) historyError.value = message(error, '卸载记录未能读取，请重试。') }
  finally { if (request === historyRequest) loading.value = false }
}
async function inspect(record, force = false) {
  if (cleaning.value || checking.value || record.installed !== false) return
  if (selectedId.value === record.id && !force) { selectedId.value = ''; preview.value = null; return }
  const request = ++inspectRequest
  selectedId.value = record.id; preview.value = null; checking.value = true; inspectError.value = ''
  try {
    const result = await api.inspectUninstallHistory(record.id)
    if (request === inspectRequest) preview.value = result
  } catch (error) { if (request === inspectRequest) inspectError.value = message(error, '残留未能核对，请重试。') }
  finally { if (request === inspectRequest) checking.value = false }
}
async function scanOld() {
  if (scanning.value || cleaning.value || checking.value) return
  const request = ++scanRequest
  scanning.value = true; scanError.value = ''
  try {
    if (!api?.findLeftovers) throw new Error('请在 TV 桌面版中检查旧目录。')
    const result = await api.findLeftovers({ root: scanScope.value.trim(), drive: props.drive })
    if (request === scanRequest) oldResult.value = result
  } catch (error) { if (request === scanRequest) scanError.value = message(error, '旧目录检查未完成，请重试。') }
  finally { if (request === scanRequest) scanning.value = false }
}
function setBusy(value) { cleaning.value = value; emit('busy-change', value) }
function changed() { oldResult.value = null; emit('changed') }
function rescan(record) { inspect(record, true) }
function recovery() { window.dispatchEvent(new CustomEvent('trashvoid-open-recovery')) }
function openLocation(target) { return locatePath(target, text => { scanError.value = text }) }
onMounted(async () => {
  await loadHistory()
  const record = records.value.find(item => item.id === props.focusId)
  if (record) inspect(record)
})
onBeforeUnmount(() => { historyRequest++; inspectRequest++; scanRequest++; api?.cancelAdvancedScan?.('leftovers'); api?.cancelAdvancedScan?.('residue'); emit('busy-change', false) })
function stopResidue() { api?.cancelAdvancedScan?.('residue') }
</script>

<template>
  <main class="leftovers-page workspace-page">
    <section class="workspace-panel">
      <header class="workspace-heading leftovers-heading">
        <h1>卸载残留</h1>
        <div class="leftovers-tools">
          <el-button size="small" :loading="loading" :disabled="cleaning || checking || scanning" @click="loadHistory">刷新记录</el-button>
          <el-button size="small" :disabled="cleaning" @click="recovery">恢复记录</el-button>
          <el-button v-if="scanning" size="small" @click="api?.cancelAdvancedScan?.('leftovers')">停止检查</el-button>
          <el-button size="small" type="primary" :loading="scanning" :disabled="cleaning || checking || loading" @click="scanOld">检查旧目录</el-button>
        </div>
      </header>
      <p class="leftovers-safety">不会自动删除。存档、聊天记录和个人设置默认保留；共用或归属不明的文件只供查看。</p>
      <section class="leftovers-section" aria-labelledby="recent-residue-title">
        <h2 id="recent-residue-title">通过 TV 卸载的应用</h2>
        <p v-if="historyError" class="leftovers-error" role="alert">{{ historyError }}</p>
        <details v-if="historyWarnings.length" class="leftovers-notes"><summary>查看记录说明</summary><p v-for="warning in historyWarnings" :key="warning">{{ warning }}</p></details>
        <el-skeleton v-if="loading" :rows="2" animated />
        <p v-else-if="!records.length && !historyError" class="leftovers-empty">暂时没有卸载记录。以后通过 TV 卸载的应用会留在这里。之前卸载的应用，点“检查旧目录”查找。</p>
        <article v-for="record in records" :key="record.id" class="record-row">
          <div class="record-summary">
            <div><strong>{{ record.name }}</strong><span class="record-date">{{ date(record.removedAt) }} 卸载</span><p>{{ record.installed === true ? '可能已重新安装，或原目录仍被其他应用使用，本次保留。' : record.note }}</p></div>
            <span v-if="record.path" class="old-residue-path">本次只核对 {{ record.path }}</span>
            <el-button size="small" type="primary" plain :disabled="cleaning || checking || scanning || record.installed !== false" :aria-expanded="selectedId === record.id" @click="inspect(record)">{{ selectedId === record.id ? '收起' : '查看残留' }}</el-button>
          </div>
          <section v-if="selectedId === record.id" class="record-details" :aria-label="record.name + '的卸载残留'">
            <ScanProgress v-if="checking" playable label="正在核对原目录和文件记录…" />
            <el-button v-if="checking" size="small" @click="stopResidue">停止残留检查</el-button>
            <p v-else-if="inspectError" class="leftovers-error" role="alert">{{ inspectError }}</p>
            <UninstallResiduePanel v-else-if="preview" :preview="preview" @busy="setBusy" @changed="changed" @rescan="rescan(record)" />
          </section>
        </article>
      </section>
      <section class="leftovers-section" aria-labelledby="old-residue-title">
        <div class="old-section-heading"><h2 id="old-residue-title">旧目录，需先确认</h2><span v-if="oldResult">{{ oldResult.items.length }} 个目录{{ oldResult.partial ? ' · 部分结果' : '' }}</span></div>
        <p class="leftovers-note">没有卸载前记录的目录，只能推测所属应用。没找到安装记录，不代表文件已经没用。</p>
        <p v-if="scanError" class="leftovers-error" role="alert">{{ scanError }}</p>
        <ScanProgress v-if="scanning" playable label="正在检查常见软件数据位置，只读取名称和文件大小…" />
        <p v-else-if="!oldResult" class="leftovers-empty">点击“检查旧目录”开始查找。不会在进入页面时扫描。</p>
        <p v-else-if="!oldResult.items.length" class="leftovers-empty">本次检查范围内没有找到可展示的旧目录，不代表所有位置都没有残留。</p>
        <details v-if="oldResult?.warnings?.length" class="leftovers-notes"><summary>查看检查范围与限制</summary><p v-for="warning in oldResult.warnings" :key="warning">{{ warning }}</p></details>
        <el-pagination v-if="oldGroups.length > 20" v-model:current-page="oldPage" small :page-size="20" :total="oldGroups.length" layout="prev, pager, next" />
        <details v-for="group in visibleOldGroups" :key="group.owner" class="old-residue-group">
          <summary><strong>{{ group.owner }}</strong><span>{{ group.items.length }} 个目录</span><b>{{ group.partial ? '至少 ' : '' }}{{ formatBytes(group.bytes) }}</b><span class="old-residue-status">待确认 · 默认保留</span></summary>
          <article v-for="item in group.items" :key="item.id" class="old-residue-row">
            <div class="old-row-heading"><strong>{{ item.name }}</strong><span>{{ item.partial ? '至少 ' : '' }}{{ formatBytes(item.bytes) }}</span><FileActionMenu :context="item.name"><el-button size="small" type="primary" plain :disabled="cleaning" @click="openLocation(item.path)">查看位置</el-button></FileActionMenu></div>
            <p>{{ item.what }}</p><p class="old-residue-path">{{ item.path }}</p>
            <details class="leftovers-notes"><summary>为什么出现在这里？</summary><p v-for="evidence in item.evidence" :key="evidence">{{ evidence }}</p><p>{{ item.handling }}</p></details>
          </article>
        </details>
      </section>
    </section>
  </main>
</template>

<style scoped>
.leftovers-heading{flex-wrap:wrap}.leftovers-tools{display:flex;flex-wrap:wrap;gap:8px}.leftovers-tools :deep(.el-button+.el-button){margin-left:0}
.leftovers-safety{margin:0 0 18px;color:var(--muted);font-size:12px;line-height:1.7}.leftovers-section+.leftovers-section{margin-top:24px;padding-top:18px;border-top:1px solid var(--line)}
.leftovers-section h2{margin:0 0 12px;font-size:15px;font-weight:600}.leftovers-empty,.leftovers-note{font-size:12px;line-height:1.8;color:var(--muted);margin:8px 0 14px}.leftovers-error{color:var(--red);font-size:13px;line-height:1.7}
.record-row{border-top:1px solid var(--line)}.record-summary{display:flex;align-items:center;justify-content:space-between;gap:18px;padding:14px 0}.record-summary>div{min-width:0}.record-summary strong{font-size:14px;overflow-wrap:anywhere}.record-date{margin-left:12px;font-size:11px;color:var(--muted)}.record-summary p{margin:5px 0 0;color:var(--muted);font-size:12px;line-height:1.65}.record-details{padding:0;background:none;border:0;border-radius:0;margin-bottom:14px;min-width:0}
.old-section-heading{display:flex;justify-content:space-between;gap:12px}.old-section-heading>span{font-size:12px;color:var(--muted)}.old-residue-group{border-top:1px solid var(--line);margin-top:10px;min-width:0}.old-residue-group>summary{display:flex;align-items:center;flex-wrap:wrap;gap:12px;padding:12px 14px;cursor:pointer;background:none;font-size:12px}.old-residue-group>summary strong{flex:1;min-width:130px;font-size:14px}.old-residue-status{color:var(--amber)}.old-residue-row{padding:14px;border-top:1px solid var(--line)}.old-row-heading{display:flex;align-items:center;gap:15px;font-size:13px}.old-row-heading>strong{flex:1;min-width:0;overflow-wrap:anywhere}.old-residue-row>p{margin:8px 0;font-size:12px;line-height:1.7;color:var(--muted)}.old-residue-path{overflow-wrap:anywhere}.leftovers-notes{font-size:12px;line-height:1.7;color:var(--muted);margin:8px 0}.leftovers-notes summary{cursor:pointer;color:var(--accent)}.leftovers-notes p{margin:5px 0;overflow-wrap:anywhere}.old-residue-group>summary:focus-visible,.leftovers-notes>summary:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
@media(max-width:700px){.leftovers-tools{width:100%}.record-date{display:block;margin:5px 0 0}.record-details{padding:0}.old-row-heading{gap:8px}.old-residue-group>summary{gap:8px}.leftovers-section+.leftovers-section{margin-top:18px}}
</style>
