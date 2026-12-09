<script setup>
import { locatePath } from '../utils/file-actions.mjs'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import UninstallResiduePanel from '../components/UninstallResiduePanel.vue'
import FileActionMenu from '../components/FileActionMenu.vue'
import LocalExplainButton from '../components/LocalExplainButton.vue'
import ScanProgress from '../components/ScanProgress.vue'
import { scanRoot } from '../utils/scan-root.mjs'
import { formatBytes } from '../utils/space-summary.mjs'

const props = defineProps({ focusId: { type: String, default: '' }, drive: { type: String, default: 'C:' } })
const emit = defineEmits(['busy-change', 'changed'])
const api = window.trashVoidAPI
const records = ref([]), historyWarnings = ref([]), loading = ref(false), historyError = ref('')
const selectedId = ref(''), preview = ref(null), checking = ref(false), inspectError = ref(''), cleaning = ref(false)
const detailRef = ref(null)
const selectedOld = ref(null)
const selectedRecord = computed(() => records.value.find(record => record.id === selectedId.value) || null)
const scanning = ref(false), oldResult = ref(null), scanError = ref(''), deepScan = ref(false)
const scanScope = ref(scanRoot(props.drive))
const oldPage = ref(1)
const registryBusy = ref(false), registryResult = ref(null), registryError = ref('')
const aiLeftoverBusy = ref(false), aiLeftoverResult = ref(null), aiLeftoverError = ref('')
const AI_PROVIDER_LABELS = { codex: 'Codex', doubao: '豆包', workbuddy: 'WorkBuddy', dsh: 'DeepSeek Harness (DSH)', claude: 'Claude Code', custom: '自定义助手' }
function readSavedAiProvider() {
  try {
    const saved = localStorage.getItem('trashvoid-assistant-provider') || 'codex'
    const rawPort = Number(localStorage.getItem('trashvoid-custom-assistant-port'))
    return {
      providerId: Object.hasOwn(AI_PROVIDER_LABELS, saved) ? saved : 'codex',
      customPort: Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535 ? rawPort : 17862
    }
  } catch { return { providerId: 'codex', customPort: 17862 } }
}
const aiSelectedProvider = ref(readSavedAiProvider().providerId)
const aiProviderChoices = Object.entries(AI_PROVIDER_LABELS).map(([id, name]) => ({ id, name }))
function onAiProviderChange() {
  aiLeftoverError.value = ''
  try { localStorage.setItem('trashvoid-assistant-provider', aiSelectedProvider.value) } catch {}
}
const registryLabels = { uninstall: '卸载项', startup: '启动项', 'app-path': '应用路径', service: '服务' }
let registryRequest = 0, aiLeftoverRequest = 0, aiLeftoverReqUuid = ''
const combinedOldItems = computed(() => {
  const merged = []
  const seenPaths = new Set()
  for (const item of oldResult.value?.items || []) {
    const key = String(item.path || '').toLowerCase()
    if (key) seenPaths.add(key)
    merged.push(item)
  }
  for (const item of aiLeftoverResult.value?.items || []) {
    const key = String(item.path || '').toLowerCase()
    if (key && seenPaths.has(key)) continue
    if (key) seenPaths.add(key)
    merged.push(item)
  }
  return merged
})
const leftTab = ref('records')
const leftTabs = computed(() => [
  { key: 'records', label: '通过 TV 卸载', count: records.value.length },
  registryBusy.value || registryResult.value || registryError.value ? { key: 'registry', label: '注册表线索', count: registryResult.value?.items?.length || 0 } : null,
  { key: 'old', label: '旧目录', count: combinedOldItems.value.length }
].filter(Boolean))
watch(registryBusy, (value) => { if (value) leftTab.value = 'registry' })
watch(scanning, (value) => { if (value) leftTab.value = 'old' })
watch(aiLeftoverBusy, (value) => { if (value) leftTab.value = 'old' })
async function inspectRegistry() {
  if (registryBusy.value || cleaning.value || checking.value || scanning.value || !api?.findResidueRegistryClues) return
  const id = ++registryRequest
  registryBusy.value = true; registryResult.value = null; registryError.value = ''
  try {
    const result = await api.findResidueRegistryClues()
    if (id === registryRequest) registryResult.value = result
  } catch (error) {
    if (id === registryRequest) registryError.value = message(error, '注册表检查未完成，请重试。')
  } finally { if (id === registryRequest) registryBusy.value = false }
}
function stopRegistry() {
  registryRequest++; registryBusy.value = false
  api?.cancelAdvancedScan?.('residue-registry')
}
watch(() => props.drive, () => { scanScope.value = scanRoot(props.drive) })
watch(scanScope, () => {
  scanRequest++
  if (scanning.value) api?.cancelAdvancedScan?.('leftovers')
  scanning.value = false
  oldResult.value = null; selectedOld.value = null; scanError.value = ''; oldPage.value = 1
})
let historyRequest = 0, inspectRequest = 0, scanRequest = 0
const oldGroups = computed(() => {
  const grouped = new Map()
  for (const item of combinedOldItems.value) {
    const owner = item.owner || '未确认来源'
    const mapKey = item.aiDiscovered ? `ai:${owner}` : owner
    if (!grouped.has(mapKey)) grouped.set(mapKey, { owner, aiDiscovered: Boolean(item.aiDiscovered), items: [], bytes: 0, partial: false })
    const group = grouped.get(mapKey)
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
  if (selectedId.value === record.id && !force) { selectedId.value = ''; preview.value = null; selectedOld.value = null; return }
  const request = ++inspectRequest
  selectedId.value = record.id; selectedOld.value = null; preview.value = null; checking.value = true; inspectError.value = ''
  try {
    const result = await api.inspectUninstallHistory(record.id)
    if (request === inspectRequest) preview.value = result
  } catch (error) { if (request === inspectRequest) inspectError.value = message(error, '残留未能核对，请重试。') }
  finally { if (request === inspectRequest) checking.value = false }
}
async function scanOld() {
  if (scanning.value || cleaning.value || checking.value || aiLeftoverBusy.value) return
  const request = ++scanRequest
  scanning.value = true; deepScan.value = false; scanError.value = ''
  try {
    if (!api?.findLeftovers) throw new Error('请在 TV 桌面版中检查旧目录。')
    const result = await api.findLeftovers({ root: scanScope.value.trim(), drive: props.drive })
    if (request === scanRequest) oldResult.value = result
  } catch (error) { if (request === scanRequest) scanError.value = message(error, '旧目录检查未完成，请重试。') }
  finally { if (request === scanRequest) scanning.value = false }
}
async function scanAiLeftovers() {
  if (aiLeftoverBusy.value || scanning.value || cleaning.value || checking.value || !api?.discoverAiLeftovers) return
  const request = ++aiLeftoverRequest
  const { customPort } = readSavedAiProvider()
  const providerId = aiSelectedProvider.value || 'codex'
  const reqUuid = aiLeftoverReqUuid = (globalThis.crypto?.randomUUID?.() || `${Date.now()}-0000-4000-8000-000000000000`)
  aiLeftoverBusy.value = true; aiLeftoverError.value = ''; aiLeftoverResult.value = null; oldPage.value = 1
  try {
    const result = await api.discoverAiLeftovers(reqUuid, providerId, providerId === 'custom' ? customPort : undefined, props.drive)
    if (request === aiLeftoverRequest) aiLeftoverResult.value = result
  } catch (error) {
    if (request === aiLeftoverRequest) aiLeftoverError.value = message(error, 'AI 识别未知残留未能完成，请检查 AI 助手连接后重试。')
  } finally {
    if (request === aiLeftoverRequest) aiLeftoverBusy.value = false
  }
}
function stopAiLeftovers() {
  aiLeftoverRequest++
  const reqUuid = aiLeftoverReqUuid
  aiLeftoverReqUuid = ''
  aiLeftoverBusy.value = false
  if (reqUuid) api?.cancelAiLeftovers?.(reqUuid)
}
function setBusy(value) { cleaning.value = value; emit('busy-change', value) }
function changed() { oldResult.value = null; aiLeftoverResult.value = null; loadHistory(); emit('changed') }
function rescan(record) { inspect(record, true) }
function openLocation(target) { return locatePath(target, text => { scanError.value = text }) }
onMounted(async () => {
  await loadHistory()
  const record = records.value.find(item => item.id === props.focusId)
  if (record) inspect(record)
})
onBeforeUnmount(() => { if (registryBusy.value) stopRegistry(); if (aiLeftoverBusy.value) stopAiLeftovers(); historyRequest++; inspectRequest++; scanRequest++; api?.cancelAdvancedScan?.('leftovers'); api?.cancelAdvancedScan?.('residue'); emit('busy-change', false) })
function stopResidue() { api?.cancelAdvancedScan?.('residue') }
</script>

<template>
  <main class="leftovers-page workspace-page">
    <section class="workspace-panel">
      <header class="workspace-heading leftovers-heading">
        <h1>卸载残留</h1>
        <div class="leftovers-tools">
          <el-button v-if="api?.findResidueRegistryClues" size="small" :disabled="cleaning || checking || scanning || aiLeftoverBusy" @click="registryBusy ? stopRegistry() : inspectRegistry()">{{ registryBusy ? '停止注册表检查' : '检查注册表线索' }}</el-button>
          <div v-if="api?.discoverAiLeftovers" class="leftovers-ai-combo">
            <select v-model="aiSelectedProvider" class="leftover-ai-select" aria-label="选择用于识别残留的 AI 助手" :disabled="aiLeftoverBusy || scanning || cleaning" @change="onAiProviderChange">
              <option v-for="choice in aiProviderChoices" :key="choice.id" :value="choice.id">{{ choice.name }}</option>
            </select>
            <span class="leftovers-ai-divider" aria-hidden="true"></span>
            <button type="button" class="leftovers-ai-action" :disabled="cleaning || checking || scanning || loading" @click="aiLeftoverBusy ? stopAiLeftovers() : scanAiLeftovers()">{{ aiLeftoverBusy ? '停止 AI 识别' : 'AI 识别残留' }}</button>
          </div>
          <el-button v-if="scanning" size="small" @click="api?.cancelAdvancedScan?.('leftovers')">停止检查</el-button>
          <el-button size="small" type="primary" :loading="scanning" :disabled="cleaning || checking || loading || aiLeftoverBusy" @click="scanOld()">检查旧目录</el-button>
        </div>
      </header>
      <p class="leftovers-safety">不会自动删除；存档、聊天记录和个人设置默认保留，共用或归属不明的文件只供查看。</p>
      <div class="leftovers-workbench" :class="{ 'has-detail': !!(selectedRecord || selectedOld), 'has-record-detail': !!selectedRecord }">
      <div class="leftovers-list" tabindex="0" role="region" aria-label="卸载记录与旧目录清单">
      <div class="leftovers-segment" role="tablist" aria-label="卸载残留分类">
        <button v-for="tab in leftTabs" :key="tab.key" type="button" role="tab" class="leftovers-segment-btn" :class="{ 'is-active': leftTab === tab.key }" :aria-selected="leftTab === tab.key" @click="leftTab = tab.key">{{ tab.label }}（{{ tab.count }}）</button>
      </div>
      <section v-show="leftTab === 'records'" class="leftovers-section" aria-labelledby="recent-residue-title">
        <h2 id="recent-residue-title">通过 TV 卸载的应用</h2>
        <p v-if="historyError" class="leftovers-error" role="alert">{{ historyError }}</p>
        <details v-if="historyWarnings.length" class="leftovers-notes"><summary>查看记录说明</summary><p v-for="warning in historyWarnings" :key="warning">{{ warning }}</p></details>
        <el-skeleton v-if="loading" :rows="2" animated />
        <p v-else-if="!records.length && !historyError" class="leftovers-empty">暂时没有卸载记录；以后通过 TV 卸载的应用会出现在这里，之前卸载的点“检查旧目录”查找。</p>
        <article v-for="record in records" :key="record.id" class="record-row">
          <div class="record-summary">
            <div class="record-line"><strong>{{ record.name }}</strong><span class="record-date">{{ date(record.removedAt) }}</span></div>
            <el-button size="small" type="primary" plain :disabled="cleaning || checking || scanning || record.installed !== false" :title="record.installed !== false ? '这个应用可能已经重新安装，原目录先保留' : '核对原目录里还剩什么'" :aria-expanded="selectedId === record.id" @click="inspect(record)">查看残留</el-button>
          </div>
        </article>
      </section>
      <section v-if="registryBusy || registryResult || registryError" v-show="leftTab === 'registry'" class="leftovers-section" aria-labelledby="registry-clue-title">
        <h2 id="registry-clue-title">注册表线索（只供查看）</h2>
        <p class="leftovers-empty">只核对选定的卸载项、启动项、应用路径和服务。不修改注册表或启动任何程序。</p>
        <ScanProgress v-if="registryBusy" playable label="正在核对登记项和程序目标…" />
        <p v-if="registryError" class="leftovers-error" role="alert">{{ registryError }}</p>
        <p v-if="registryResult?.partial" class="leftovers-empty">只读取到部分结果；未列出的内容不代表没有残留。</p>
        <p v-if="registryResult && !registryResult.items.length" class="leftovers-empty">没有找到证据足够的可展示线索。</p>
        <details v-for="item in registryResult?.items || []" :key="item.id" class="leftovers-notes">
          <summary>{{ registryLabels[item.source] }} · {{ item.owner }} · {{ item.name }}</summary>
          <p>{{ item.evidence }} 仅供核对，不等于可删除。</p>
          <p class="old-detail-path">{{ item.key }}</p><p class="old-detail-path">{{ item.target }}</p>
        </details>
      </section>
      <section v-show="leftTab === 'old'" class="leftovers-section" aria-labelledby="old-residue-title">
        <h2 id="old-residue-title">旧目录，需先确认</h2>
        <p v-if="scanError" class="leftovers-error" role="alert">{{ scanError }}</p>
        <p v-if="aiLeftoverError" class="leftovers-error" role="alert">{{ aiLeftoverError }}</p>
        <ScanProgress v-if="scanning" playable label="正在检查本机及各本地磁盘的标准软件数据位置，只读取目录信息…" />
        <ScanProgress v-if="aiLeftoverBusy" playable label="正在筛选未知旧目录并交由 AI 识别归属与风险（不发送个人文件名或路径）…" />
        <p v-if="!scanning && !aiLeftoverBusy && !oldResult && !aiLeftoverResult" class="leftovers-empty">点右上角「检查旧目录」查已知软件残留，或点「AI 识别残留」由 AI 识别陌生软件遗留目录。</p>
        <p v-else-if="!scanning && !aiLeftoverBusy && !combinedOldItems.length" class="leftovers-empty">本次范围内没有找到可展示的未知旧目录，不代表所有位置都没有残留。</p>
        <details v-if="oldResult?.warnings?.length" class="leftovers-notes"><summary>查看检查范围与限制</summary><p v-for="warning in oldResult.warnings" :key="warning">{{ warning }}</p></details>
        <el-pagination v-if="oldGroups.length > 20" v-model:current-page="oldPage" small :page-size="20" :total="oldGroups.length" layout="prev, pager, next" />
        <div v-if="visibleOldGroups.length" class="old-list-surface">
          <template v-for="group in visibleOldGroups" :key="group.owner + (group.aiDiscovered ? ':ai' : '')">
            <button
              v-if="group.items.length === 1"
              type="button"
              class="old-flat-row"
              :class="{ selected: selectedOld && selectedOld.id === group.items[0].id }"
              :disabled="cleaning || checking"
              :aria-pressed="selectedOld?.id === group.items[0].id"
              @click="selectedOld = group.items[0]; selectedId = ''; preview = null"
            >
              <span class="old-row-main">
                <strong :title="group.owner">{{ group.owner }}</strong>
                <span v-if="group.items[0].name && group.items[0].name.toLowerCase() !== group.owner.toLowerCase()" class="old-row-sub" :title="group.items[0].name">{{ group.items[0].name }}<template v-if="group.aiDiscovered"> · AI 识别</template></span>
                <span v-else-if="group.aiDiscovered" class="old-row-sub">AI 识别</span>
              </span>
              <span class="old-row-size">{{ group.items[0].sizeUnknown ? '大小未测量' : (group.items[0].partial ? '至少 ' : '') + formatBytes(group.items[0].bytes) }}</span>
            </button>
            <details v-else class="old-residue-group">
              <summary>
                <span class="old-row-main">
                  <strong :title="group.owner">{{ group.owner }}</strong>
                  <span class="old-row-sub">{{ group.items.length }} 个目录<template v-if="group.aiDiscovered"> · AI 识别</template></span>
                </span>
                <span class="old-row-size">{{ group.items.every(i => i.sizeUnknown) ? '大小未测量' : (group.partial ? '至少 ' : '') + formatBytes(group.bytes) }}</span>
              </summary>
              <div class="old-group-children">
                <button
                  v-for="item in group.items"
                  :key="item.id"
                  type="button"
                  class="old-flat-row is-child"
                  :class="{ selected: selectedOld && selectedOld.id === item.id }"
                  :disabled="cleaning || checking"
                  :aria-pressed="selectedOld?.id === item.id"
                  @click="selectedOld = item; selectedId = ''; preview = null"
                >
                  <span class="old-row-main">
                    <span class="old-row-sub" :title="item.name">{{ item.name }}</span>
                  </span>
                  <span class="old-row-size">{{ item.sizeUnknown ? '大小未测量' : (item.partial ? '至少 ' : '') + formatBytes(item.bytes) }}</span>
                </button>
              </div>
            </details>
          </template>
        </div>
      </section>
      </div>
      <aside v-if="selectedOld" class="leftovers-detail" aria-label="旧目录详情">
        <header class="leftovers-detail-heading">
          <div><h2>{{ selectedOld.name }}</h2><p>{{ selectedOld.owner }} · {{ selectedOld.sizeUnknown ? '大小未测量' : (selectedOld.partial ? '至少 ' : '') + formatBytes(selectedOld.bytes) }}<template v-if="selectedOld.aiDiscovered"> · AI 识别</template></p></div>
          <el-button size="small" @click="selectedOld = null">收起</el-button>
        </header>
        <div class="leftovers-detail-body">
          <p v-if="selectedOld.what" class="old-detail-summary">{{ selectedOld.what }}</p>
          <p v-if="selectedOld.aiDiscovered && selectedOld.reason" class="old-detail-reason">{{ selectedOld.reason }}</p>
          <FileActionMenu :context="selectedOld.name">
            <el-button size="small" @click="openLocation(selectedOld.path)">位置</el-button>
            <LocalExplainButton size="small" :path="selectedOld.path" :bytes="selectedOld.bytes" :bytes-partial="selectedOld.partial" :size-unknown="selectedOld.sizeUnknown" label="识别" />
          </FileActionMenu>
          <details class="leftovers-notes"><summary>路径与核对原因</summary><p class="old-detail-path">{{ selectedOld.path }}</p><p v-for="evidence in selectedOld.evidence" :key="evidence">{{ evidence }}</p><p v-if="selectedOld.handling">{{ selectedOld.handling }}</p></details>
        </div>
      </aside>
      <aside v-else-if="selectedRecord" ref="detailRef" class="leftovers-detail" :aria-label="selectedRecord.name + '的卸载残留'">
        <header class="leftovers-detail-heading">
          <div><h2>{{ selectedRecord.name }}</h2><p>{{ selectedRecord.installed === true ? '可能已重新安装，或原目录仍被其他应用使用，本次保留。' : selectedRecord.note }}</p></div>
          <el-button size="small" :disabled="cleaning || checking" @click="selectedId = ''; preview = null">收起</el-button>
        </header>
        <div class="leftovers-detail-body">
          <ScanProgress v-if="checking" playable label="正在核对原目录和文件记录…" />
          <el-button v-if="checking" size="small" @click="stopResidue">停止残留检查</el-button>
          <p v-else-if="inspectError" class="leftovers-error" role="alert">{{ inspectError }}</p>
          <UninstallResiduePanel v-else-if="preview" compact :preview="preview" @busy="setBusy" @changed="changed" @rescan="rescan(selectedRecord)" />
        </div>
      </aside>
      </div>
    </section>
  </main>
</template>

<style scoped>
.leftovers-heading{flex-wrap:wrap}.leftovers-tools{display:flex;flex-wrap:wrap;gap:8px}.leftovers-tools :deep(.el-button+.el-button){margin-left:0}
.leftovers-safety{margin:0 0 18px;color:var(--muted);font-size:12px;line-height:1.7}.leftovers-section+.leftovers-section{margin-top:var(--page-block-gap);padding-top:var(--page-group-gap);border-top:1px solid var(--line)}
.leftovers-section h2{margin:0 0 12px;font-size:15px;font-weight:600}.leftovers-empty,.leftovers-note{font-size:12px;line-height:1.65;color:var(--muted);margin:8px 0 14px}.leftovers-error{color:var(--red);font-size:13px;line-height:1.7}
.record-row{border-top:1px solid var(--line)}.record-summary{display:flex;align-items:center;justify-content:space-between;gap:18px;padding:10px 0;min-height:52px}.record-line{display:flex;align-items:baseline;gap:10px;min-width:0}
.record-line strong{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.record-date{white-space:nowrap}.record-summary>div{min-width:0}.record-summary strong{font-size:14px;overflow-wrap:anywhere}.record-date{margin-left:12px;font-size:11px;color:var(--muted)}.record-summary .old-residue-path{max-width:38%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:11px;color:var(--muted)}.record-blocked{flex-shrink:0;font-size:11px;color:var(--muted)}.leftovers-workbench{display:grid;grid-template-columns:minmax(0,1fr);gap:20px;align-items:start}
.leftovers-workbench.has-detail{grid-template-columns:minmax(0,1fr) minmax(340px,420px)}
.leftovers-list{min-width:0}
.leftovers-detail{position:sticky;top:12px;display:flex;flex-direction:column;min-width:0;max-height:calc(100vh - 150px);padding:4px 0 0 20px;border-left:1px solid var(--line)}
.leftovers-detail-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding-bottom:12px;border-bottom:1px solid var(--line)}
.leftovers-detail-heading h2{margin:0;font-size:15px;font-weight:600;overflow-wrap:anywhere}
.leftovers-detail-heading p{margin:5px 0 0;font-size:11px;color:var(--muted);line-height:1.65}
.leftovers-detail-body{min-height:0;overflow:auto;padding:12px 0 16px}
.leftovers-detail-body :deep(.residue-reason){white-space:normal;overflow-wrap:anywhere}
.leftovers-detail-body :deep(.residue-table){border:0;border-radius:0;background:none;padding:0}
.leftovers-detail-body :deep(.residue-row){border:0;border-top:1px solid #eef1f7;border-radius:0;padding:8px 2px}
.leftovers-detail-body :deep(.residue-row:first-child){border-top:0}
.leftovers-detail-body :deep(.residue-list){padding:0}
.old-detail-path{margin:0 0 12px;font-size:12px;color:var(--muted);overflow-wrap:anywhere}
.leftovers-detail-body :deep(.residue-name strong){font-size:13px}
.leftovers-detail-body :deep(.residue-path){font-size:11px}
@media(max-width:1100px){.leftovers-workbench.has-detail{grid-template-columns:minmax(0,1fr)}.leftovers-detail{position:static;max-height:none;margin-top:8px}}
.old-section-heading{display:flex;justify-content:space-between;gap:12px}.old-section-heading>span{font-size:12px;color:var(--muted)}.old-residue-group{border-top:1px solid var(--line);margin-top:10px;min-width:0}.old-residue-group>summary{display:flex;align-items:center;flex-wrap:wrap;gap:12px;padding:8px 14px;cursor:pointer;background:none;font-size:12px}.old-residue-group>summary strong{flex:1;min-width:130px;font-size:14px}.old-residue-status{color:var(--amber)}.old-residue-row{padding:7px 12px;border-top:1px solid var(--line)}.old-row-heading{display:flex;align-items:baseline;gap:12px;width:100%;padding:7px 12px;border:0;background:none;font:inherit;text-align:left;cursor:pointer;font-size:13px;border-radius:8px}.old-row-heading:hover{background:#f3f6fd}.old-row-heading.selected{background:var(--accent-soft)}.old-row-heading .old-residue-path{margin-left:auto;max-width:46%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:11px;color:var(--muted)}.old-row-heading>strong{flex:1;min-width:0;overflow-wrap:anywhere}.old-residue-row>p{margin:4px 0 0;font-size:11px;line-height:1.6;color:var(--muted)}.old-residue-path{overflow-wrap:anywhere}.leftovers-notes{font-size:12px;line-height:1.7;color:var(--muted);margin:8px 0}.leftovers-notes summary{cursor:pointer;color:var(--accent)}.leftovers-notes p{margin:5px 0;overflow-wrap:anywhere}.old-residue-group>summary:focus-visible,.leftovers-notes>summary:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
@media(max-width:700px){.leftovers-tools{width:100%}.record-date{display:block;margin:5px 0 0}.record-details{padding:0}.old-row-heading{gap:8px}.old-residue-group>summary{gap:8px}.leftovers-section+.leftovers-section{margin-top:18px}}
.leftovers-page.workspace-page{height:100dvh;min-height:0;padding-bottom:16px;overflow:hidden}
.leftovers-page>.workspace-panel{min-height:0;overflow:auto}
.leftovers-workbench{flex:1 1 0;min-height:180px;align-items:stretch}
.leftovers-workbench.has-detail{grid-template-columns:minmax(0,1fr) minmax(340px,43%);gap:28px}
.leftovers-workbench.has-record-detail{grid-template-columns:minmax(0,1fr) minmax(340px,60%)}
.leftovers-list{overflow:auto;scrollbar-width:thin;overscroll-behavior:contain;padding:2px 10px 8px 2px}
.leftovers-list:focus-visible,.old-row-heading:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.leftovers-detail{position:static;min-height:0;max-height:none;padding:16px 0 0 22px;margin:0}
.leftovers-detail-heading{flex-shrink:0}
.leftovers-detail-body{overscroll-behavior:contain;scrollbar-width:thin}
.record-row:has([aria-expanded="true"]){background:var(--accent-soft)}
.record-summary{padding:12px 8px}
.old-residue-group>summary::before{content:'▸';color:var(--accent)}
.old-residue-group[open]>summary::before{content:'▾'}
@media(max-width:850px){
  .leftovers-workbench.has-detail{display:flex;flex-direction:column}
  .leftovers-workbench.has-detail .leftovers-list{flex:0 1 auto;max-height:30dvh;min-height:85px}
  .leftovers-detail{flex:1 1 180px;border-left:0;border-top:1px solid var(--line);padding:14px 2px 0}
}
</style>

<style scoped>
.leftovers-segment{display:inline-grid;grid-auto-flow:column;grid-auto-columns:1fr;padding:3px;border-radius:10px;background:var(--fill,#eef1f6);margin:0 0 16px}
.leftovers-segment-btn{border:0;background:transparent;color:var(--muted);font:inherit;font-size:13px;font-weight:500;padding:7px 18px;border-radius:7.5px;cursor:pointer;white-space:nowrap;transition:background-color .16s cubic-bezier(0.22,1,0.36,1),color .16s cubic-bezier(0.22,1,0.36,1),box-shadow .16s cubic-bezier(0.22,1,0.36,1)}
.leftovers-segment-btn:hover{color:var(--text)}
.leftovers-segment-btn.is-active{background:#ffffff;color:var(--text);font-weight:600;box-shadow:0 1px 3px rgba(15,23,42,.08),0 0 0 .5px rgba(15,23,42,.06)}
.leftovers-segment-btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.leftovers-section h2{display:none}
.leftovers-section+.leftovers-section{margin-top:0;padding-top:0;border-top:0}
.leftovers-tools{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.old-list-surface{border:1px solid var(--line);border-radius:12px;background:#ffffff;overflow:hidden}
.old-list-surface>:not(:first-child){border-top:1px solid var(--line)}
.old-flat-row{display:flex;align-items:center;justify-content:space-between;gap:16px;width:100%;padding:13px 16px;border:0;background:transparent;font:inherit;text-align:left;cursor:pointer;transition:background-color .14s cubic-bezier(0.22,1,0.36,1)}
.old-flat-row:hover{background:#f8f9fc}
.old-flat-row.selected{background:var(--accent-soft)}
.old-flat-row.is-child{padding:11px 16px 11px 32px;background:#fbfbfd}
.old-flat-row.is-child:hover{background:#f3f6fd}
.old-flat-row.is-child.selected{background:var(--accent-soft)}
.old-flat-row:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.old-residue-group{margin:0;border-top:0}
.old-residue-group>summary{display:flex;align-items:center;gap:8px;padding:13px 16px;cursor:pointer;list-style:none;font-size:13.5px;transition:background-color .14s cubic-bezier(0.22,1,0.36,1)}
.old-residue-group>summary::-webkit-details-marker{display:none}
.old-residue-group>summary:hover{background:#f8f9fc}
.old-residue-group>summary::before{content:'▸';color:var(--muted);font-size:11px;flex-shrink:0}
.old-residue-group[open]>summary::before{content:'▾';color:var(--accent)}
.old-group-children{border-top:1px solid var(--line)}
.old-group-children>.old-flat-row+.old-flat-row{border-top:1px solid var(--line)}
.old-row-main{display:flex;align-items:baseline;gap:8px;min-width:0;flex:1 1 auto}
.old-row-main strong{font-size:13.5px;font-weight:600;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:0 1 auto;min-width:0}
.old-row-sub{font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:0 1 auto;min-width:0}
.old-row-size{font-size:13px;font-weight:600;color:var(--text);font-variant-numeric:tabular-nums;white-space:nowrap;flex-shrink:0}
.old-ai-badge{padding:1px 6px;border-radius:999px;background:var(--accent-soft);color:var(--accent);font-size:11px;font-weight:600;flex-shrink:0}
.old-detail-summary{margin:0 0 8px;font-size:13px;line-height:1.65;color:var(--text)}
.old-detail-reason{margin:0 0 12px;font-size:12px;line-height:1.6;color:var(--muted)}
@media(prefers-reduced-motion:reduce){.leftovers-segment-btn,.old-flat-row,.old-residue-group>summary{transition:none}}
</style>
