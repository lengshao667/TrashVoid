<script setup>
import { computed, ref, watch } from 'vue'
import AiExplainButton from './AiExplainButton.vue'
import ApplicationUninstallButton from './ApplicationUninstallButton.vue'

const props = defineProps({
  apps: { type: Array, default: () => [] },
  leftovers: { type: Array, default: () => [] },
  loading: Boolean,
  enriching: Boolean,
  warnings: { type: Array, default: () => [] },
  leftoversLoading: Boolean
})
const emit = defineEmits(['location', 'remove-leftover', 'refresh', 'check-leftovers'])
const query = ref('')
const purpose = ref('all')
const usePurposeGroups = computed(() => purpose.value !== 'all')
const drive = ref('all')
const order = ref('size-desc')
const showCandidates = ref(false)
const iconFailures = ref({})
const expandedAppId = ref(null)
function appKey(app) { return app.id || app.name }
function toggleApp(app) { expandedAppId.value = expandedAppId.value === appKey(app) ? null : appKey(app) }

function bytesOf(item) {
  if (item.bytes != null) return Number(item.bytes) || 0
  return item.sizeMb == null ? null : (Number(item.sizeMb) || 0) * 1024 ** 2
}
function size(bytes) {
  if (bytes == null) return '大小未知'
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}
function sizeLabel(app) {
  const bytes = bytesOf(app)
  if (bytes == null) return '大小未知'
  if (app.sizeScope === 'executable-only') return `仅启动文件 ${size(bytes)}`
  if (app.sizePartial) return `已统计至少 ${size(bytes)}`
  return size(bytes)
}
function sizeNote(app) {
  if (bytesOf(app) == null) return ''
  if (app.sizeScope === 'executable-only') return '仅启动文件'
  if (app.sizePartial) return '已统计至少'
  return ''
}
function locationOf(app) { return app.location || app.shortcutPath || app.path || '' }
function driveOf(app) { return locationOf(app).match(/^([A-Za-z]:)/)?.[1].toUpperCase() || '' }
function installDate(value) {
  const text = String(value || '')
  return /^\d{8}$/.test(text) ? `${text.slice(0, 4)}/${Number(text.slice(4, 6))}/${Number(text.slice(6, 8))}` : text
}
function initials(name) { return String(name || '应用').trim().slice(0, 1).toUpperCase() }
function iconKey(app) { return `${app.id || app.name}:${String(app.iconDataUrl || '').slice(-32)}` }
function hasIcon(app) { return Boolean(app.iconDataUrl && !iconFailures.value[iconKey(app)]) }
function iconLoadFailed(app) { iconFailures.value[iconKey(app)] = true }
function sourceLabel(app) {
  return { 'installed-registry': '安装登记', appx: '应用包', 'desktop-shortcut': '桌面线索', 'start-menu': '开始菜单', 'downloaded-portable': '程序文件' }[app.source] || '本机信息'
}

const purposeOptions = computed(() => {
  const values = new Map()
  for (const app of props.apps) values.set(app.purposeCategory || 'software', app.purposeLabel || '其他应用')
  return [...values].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
})
const driveOptions = computed(() => [...new Set(props.apps.map(driveOf).filter(Boolean))].sort())
const registeredApps = computed(() => props.apps.filter(app => app.identityVerified !== false))
const knownBytes = computed(() => registeredApps.value.reduce((sum, app) => sum + (bytesOf(app) || 0), 0))
const unknownCount = computed(() => registeredApps.value.filter(app => bytesOf(app) == null || app.sizePartial).length)
const visibleApps = computed(() => {
  const needle = query.value.trim().toLocaleLowerCase('zh-CN')
  const rows = props.apps.filter(app => {
    const searchable = [app.name, app.publisher, app.purposeLabel, app.purposeSummary, locationOf(app)].join(' ').toLocaleLowerCase('zh-CN')
    return (!needle || searchable.includes(needle)) &&
      (purpose.value === 'all' || purpose.value === 'grouped' || (app.purposeCategory || 'software') === purpose.value) &&
      (drive.value === 'all' || driveOf(app) === drive.value)
  })
  return [...rows].sort((a, b) => {
    if (order.value === 'name') return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN')
    const delta = (bytesOf(b) ?? -1) - (bytesOf(a) ?? -1)
    return delta || String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN')
  })
})
const applicationSections = computed(() => [
  { key: 'registered', supplementary: false, items: visibleApps.value.filter(app => app.identityVerified !== false) },
  { key: 'candidates', supplementary: true, items: visibleApps.value.filter(app => app.identityVerified === false) }
].filter(section => section.items.length).map(section => {
  if (!usePurposeGroups.value) return { ...section, groups: [{ key: section.key, items: section.items }] }
  const groups = new Map()
  for (const app of section.items) {
    const key = app.purposeCategory || 'software'
    if (!groups.has(key)) groups.set(key, { key, label: app.purposeLabel || '其他应用', items: [] })
    groups.get(key).items.push(app)
  }
  return { ...section, groups: [...groups.values()] }
}))
watch(visibleApps, apps => {
  if (!apps.some(app => appKey(app) === expandedAppId.value)) expandedAppId.value = apps[0] ? appKey(apps[0]) : null
}, { immediate: true })
</script>

<template>
  <section class="application-manager">
    <header class="application-heading">
      <div>
        <h2>应用管理</h2>
        <p>查看用途和占用，确认不用后再卸载。</p>
      </div>
      <div class="application-summary" aria-label="应用统计">
        <strong>{{ registeredApps.length }}</strong><span>个已登记应用</span>
        <strong>{{ size(knownBytes) }}</strong><span>已统计空间</span>
      </div>
    </header>

    <div class="application-toolbar" aria-label="筛选应用">
      <el-input v-model="query" clearable placeholder="搜索应用、用途或发布者" aria-label="搜索应用" />
      <el-select v-model="drive" aria-label="按磁盘筛选"><el-option label="所有磁盘" value="all"/><el-option v-for="item in driveOptions" :key="item" :label="item" :value="item"/></el-select>
      <el-select v-model="purpose" :disabled="enriching" aria-label="按用途筛选"><el-option label="所有用途" value="all"/><el-option label="按用途分类" value="grouped"/><el-option v-for="item in purposeOptions" :key="item.value" :label="item.label" :value="item.value"/></el-select>
      <el-select v-model="order" aria-label="应用排序"><el-option label="大小从大到小" value="size-desc"/><el-option label="名称排序" value="name"/></el-select>
    </div>

    <div class="application-load-state"><span v-if="enriching" role="status">已显示安装记录，正在补充应用包、图标和用途…</span><span v-else>可直接查看应用，无需先扫描磁盘。</span><el-button size="small" type="primary" :disabled="loading || enriching" @click="emit('refresh')">刷新应用</el-button></div>
    <p v-for="warning in warnings" :key="warning" class="application-warning" role="status">{{ warning }}</p>
    <p v-if="unknownCount" class="size-note">{{ unknownCount }} 个应用的大小尚未完整确认。系统登记值可能不包含应用保存的个人数据。</p>
    <el-skeleton v-if="loading" :rows="5" animated />
    <div v-else-if="visibleApps.length === 0" class="application-empty">{{ enriching ? '正在读取其他应用来源…' : '没有找到符合条件的应用。' }}</div>
    <template v-else>
    <section v-for="section in applicationSections" :key="section.key" class="application-section">
      <button v-if="section.supplementary" type="button" class="candidate-heading" :aria-expanded="showCandidates" @click="showCandidates = !showCandidates">{{ showCandidates ? '⌄' : '›' }} 补充发现 {{ section.items.length }} 个程序 · 未找到对应安装登记</button>
      <div v-if="!section.supplementary || showCandidates" class="application-list readable-table">
      <section v-for="group in section.groups" :key="group.key" class="application-purpose-group">
      <header v-if="usePurposeGroups" class="application-purpose-heading"><h3>{{ group.label }}</h3><span>{{ group.items.length }} 项</span></header>
      <article v-for="app in group.items" :key="appKey(app)" class="application-row">
        <div class="application-row-summary data-row">
        <div class="application-ident data-cell" :title="locationOf(app) || '系统未提供安装位置'">
          <img v-if="hasIcon(app)" class="application-icon" :src="app.iconDataUrl" alt="" @error="iconLoadFailed(app)" />
          <span v-else class="application-icon application-icon-fallback" aria-hidden="true">{{ initials(app.name) }}</span>
          <div class="application-main">
            <button type="button" class="application-expand data-title" :title="app.name" :aria-expanded="expandedAppId === appKey(app)" @click="toggleApp(app)">{{ app.name }}</button>
            <span class="data-subtitle">{{ app.publisher || '发布者未提供' }}</span>
          </div>
        </div>
        <div class="data-cell application-size" :title="sizeLabel(app)"><strong class="data-size">{{ size(bytesOf(app)) }}</strong><span v-if="sizeNote(app)" class="data-subtitle">{{ sizeNote(app) }}</span></div>
        <el-button size="small" text :aria-expanded="expandedAppId === appKey(app)" :aria-label="(expandedAppId === appKey(app) ? '收起 ' : '查看 ') + app.name" @click="toggleApp(app)">{{ expandedAppId === appKey(app) ? '收起' : '查看' }}</el-button>
        </div>
        <section v-if="expandedAppId === appKey(app)" class="application-details" :aria-label="app.name + '的用途与信息'">
          <div class="application-detail-content">
            <div class="data-cell"><p class="application-purpose-copy data-subtitle">{{ app.purposeSummary || (enriching ? '正在补充用途分析…' : app.identitySourceLabel || '具体用途尚未确认') }}</p><span class="data-path">{{ locationOf(app) || '系统未提供安装位置' }}</span></div>
            <dl class="application-metadata">
              <dt>版本</dt><dd class="data-ellipsis">{{ app.version || '未提供' }}</dd>
              <dt>类型</dt><dd>{{ app.architectureLabel || app.softwareTypeLabel || '—' }}</dd>
              <dt>安装日期</dt><dd>{{ installDate(app.installed) || '未提供' }}</dd>
              <dt>来源</dt><dd>{{ sourceLabel(app) }}</dd>
            </dl>
          </div>
        <div class="application-actions data-actions">
          <el-button size="small" :disabled="!locationOf(app)" @click="emit('location', locationOf(app))">位置</el-button>
          <AiExplainButton v-if="app.identityVerified === true || locationOf(app)" :path="locationOf(app)" :application-id="app.identityVerified === true ? app.id : ''" label="分析" />
          <ApplicationUninstallButton v-if="app.uninstallAvailable" :name="app.name" :reference="{ source: 'applications', id: app.id }" />
        </div>
        </section>
      </article>
      </section>
    </div>
    </section>
    </template>

    <div class="application-secondary"><el-button size="small" :loading="leftoversLoading" :disabled="loading" @click="emit('check-leftovers')">检查卸载残留</el-button></div>

    <details v-if="leftovers.length" class="leftovers-block">
      <summary>另外发现 {{ leftovers.length }} 个可能的卸载残留</summary>
      <p>这些不是已安装应用。确认对应应用已经卸载后，再单独处理。</p>
      <div class="leftover-list data-table">
        <div class="data-head"><span>残留名称</span><span>大小</span><span>位置</span><span>操作</span></div>
        <div v-for="item in leftovers" :key="item.id || item.path" class="leftover-row data-row">
          <strong class="data-title">{{ item.name }}</strong>
          <span class="data-size">{{ size(bytesOf(item)) }}</span>
          <span class="data-ellipsis" :title="item.path">{{ item.path }}</span>
          <div class="data-actions"><el-button size="small" @click="emit('location', item.path)">位置</el-button><el-button size="small" @click="emit('remove-leftover', item)">移入回收站</el-button></div>
        </div>
      </div>
    </details>
  </section>
</template>

<style scoped>
.application-manager{color:var(--text)}
.application-load-state{display:flex;justify-content:space-between;align-items:center;gap:12px;margin:10px 0;color:var(--muted);font-size:12px}.application-warning{padding:8px 10px;color:#946118;background:#fff6e5;font-size:12px;border-radius:6px}.application-section+.application-section{margin-top:16px}.candidate-heading{display:block;width:100%;border:1px solid var(--line);border-radius:6px;padding:10px 12px;background:#edf5f2;color:#236854;text-align:left;font:inherit;font-size:12px;cursor:pointer}.candidate-heading:focus-visible{outline:2px solid var(--green-soft)}.candidate-heading+.application-list{margin-top:7px}.application-secondary{margin-top:16px}
.application-heading{display:flex;align-items:flex-end;justify-content:space-between;gap:24px;margin-bottom:18px}.application-heading h2{margin:0 0 5px;font-size:22px;font-weight:650}.application-heading p{margin:0;color:var(--muted);font-size:12px}.application-summary{display:grid;grid-template-columns:auto auto;align-items:baseline;gap:2px 7px;text-align:right}.application-summary strong{font-size:14px}.application-summary span{color:var(--muted);font-size:12px}
.application-toolbar{display:grid;grid-template-columns:minmax(220px,1fr) 140px 150px 160px;gap:9px;margin-bottom:8px}.size-note{margin:8px 0 12px;color:var(--muted);font-size:12px}.application-empty{padding:36px;text-align:center;color:var(--muted)}
.application-list{--data-min-width:0;--data-columns:minmax(0,1fr) 110px 65px}.application-ident{display:flex;align-items:center;gap:12px;min-width:0}.application-icon{width:32px;height:32px;flex:0 0 32px;border-radius:5px;object-fit:contain}.application-icon-fallback{display:grid;place-items:center;background:var(--panel-2);color:var(--accent);font-weight:600}.application-main{min-width:0;flex:1}.application-actions :deep(.el-button+.el-button){margin-left:0}
.application-purpose-group+.application-purpose-group{margin-top:18px}.application-purpose-heading{display:flex;align-items:center;justify-content:space-between;gap:14px;color:var(--muted);font-size:12px;margin:14px 0 8px}.application-purpose-heading h3{margin:0;font-size:12px;font-weight:500}.application-row-summary.data-row{min-width:0;min-height:80px;padding:14px 0;gap:16px;background:none}.application-expand{display:block;width:100%;padding:0;border:0;background:none;color:var(--text);font:inherit;text-align:left;cursor:pointer}.application-expand:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.application-row-summary .data-subtitle{margin-top:4px}.application-size{text-align:right}.application-details{margin:0 0 12px 44px;padding:15px 16px;background:#f1f4fc;border-radius:5px}.application-detail-content{display:grid;grid-template-columns:minmax(0,1fr) minmax(180px,220px);gap:24px}.application-purpose-copy.data-subtitle{margin:0;font-size:12px;color:var(--text);line-height:1.8}.application-metadata{display:grid;grid-template-columns:60px minmax(0,1fr);gap:5px 8px;margin:0;font-size:11px;line-height:1.65}.application-metadata dt{color:var(--muted)}.application-metadata dd{margin:0;overflow-wrap:anywhere}.application-actions{margin-top:12px;justify-content:flex-start}.application-details .data-path{margin-top:8px}.application-details .data-ellipsis{font-size:11px}
.leftovers-block{margin-top:18px;padding:13px 15px;border:1px solid #efdcae;border-radius:8px;background:#fffcf4}.leftovers-block>summary{cursor:pointer;font-weight:700}.leftovers-block>p{color:var(--muted);font-size:12px}.leftover-list{--data-columns:minmax(180px,1fr) 110px minmax(240px,1.6fr) 215px;--data-min-width:780px}
@media(max-width:900px){.application-toolbar{grid-template-columns:1fr 1fr}}
@media(max-width:620px){.application-heading{align-items:flex-start;flex-direction:column}.application-summary{text-align:left}.application-toolbar{grid-template-columns:1fr}}
@media(max-width:760px){.application-detail-content{grid-template-columns:1fr;gap:12px}.application-row-summary.data-row{gap:9px;grid-template-columns:minmax(0,1fr) 90px 52px}.application-details{margin-left:0}.application-toolbar{grid-template-columns:1fr 1fr}.application-heading{gap:12px}}
</style>
<style scoped>
.candidate-heading{background:var(--panel-2);color:var(--text);border-color:var(--line)}
</style>
