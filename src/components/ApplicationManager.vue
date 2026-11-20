<script setup>
import { plainLanguage } from '../utils/plain-language.mjs'
import { computed, ref, watch } from 'vue'
import LocalExplainButton from './LocalExplainButton.vue'
import ApplicationUninstallButton from './ApplicationUninstallButton.vue'
import FileActionMenu from './FileActionMenu.vue'
import ScanProgress from './ScanProgress.vue'

const props = defineProps({
  apps: { type: Array, default: () => [] },
  loading: Boolean,
  enriching: Boolean,
  warnings: { type: Array, default: () => [] }
})
const emit = defineEmits(['location', 'refresh', 'leftovers'])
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
  if (app.sizeScope === 'shared-directory') return app.sharedWith ? `与 ${app.sharedWith} 共用同一个文件夹` : '与其他应用共用同一个文件夹'
  if (bytes == null) return '大小未知'
  if (app.sizeScope === 'executable-only') return `仅启动文件 ${size(bytes)}`
  if (app.sizePartial) return `已统计至少 ${size(bytes)}`
  return size(bytes)
}
function sizeNote(app) {
  if (app.sizeScope === 'shared-directory') return '大小算在占有它的那个应用里'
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
  return { 'installed-registry': '安装记录', appx: '应用包', 'desktop-shortcut': '桌面线索', 'start-menu': '开始菜单', 'downloaded-portable': '程序文件' }[app.source] || '本机信息'
}

const purposeOptions = computed(() => {
  const values = new Map()
  for (const app of props.apps) values.set(app.purposeCategory || 'software', app.purposeLabel || '其他应用')
  return [...values].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
})
const driveOptions = computed(() => [...new Set(props.apps.map(driveOf).filter(Boolean))].sort())
const registeredApps = computed(() => props.apps.filter(app => app.identityVerified !== false))
const knownBytes = computed(() => registeredApps.value.reduce((sum, app) => sum + (bytesOf(app) || 0), 0))
const unknownCount = computed(() => registeredApps.value.filter(app => app.sizeScope !== 'shared-directory' && (bytesOf(app) == null || app.sizePartial)).length)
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
const selectedApp = computed(() => visibleApps.value.find(app => appKey(app) === expandedAppId.value && (app.identityVerified !== false || showCandidates.value)) || null)
watch([visibleApps, showCandidates], ([apps, candidates]) => {
  const available = apps.filter(app => app.identityVerified !== false || candidates)
  if (!available.some(app => appKey(app) === expandedAppId.value)) expandedAppId.value = null
}, { immediate: true })
</script>

<template>
  <section class="application-manager workspace-content">
    <header class="application-heading workspace-heading">
      <div>
        <h2>应用管理</h2>
      </div>
      <div class="application-heading-side">

      <div class="application-summary" aria-label="应用统计">
        <strong>{{ registeredApps.length }}</strong><span>个已记录应用</span>
        <strong>{{ size(knownBytes) }}</strong><span>已统计空间</span>
      </div>
      </div>
    </header>

    <div class="application-toolbar" aria-label="筛选应用">
      <el-input v-model="query" clearable placeholder="搜索应用、用途或发布者" aria-label="搜索应用" />
      <el-select v-model="drive" aria-label="按磁盘筛选"><el-option label="所有磁盘" value="all"/><el-option v-for="item in driveOptions" :key="item" :label="item" :value="item"/></el-select>
      <el-select v-model="purpose" :disabled="enriching" aria-label="按用途筛选"><el-option label="所有用途" value="all"/><el-option label="按用途分类" value="grouped"/><el-option v-for="item in purposeOptions" :key="item.value" :label="item.label" :value="item.value"/></el-select>
      <el-select v-model="order" aria-label="应用排序"><el-option label="大小从大到小" value="size-desc"/><el-option label="名称排序" value="name"/></el-select>
    </div>

    <div class="application-load-state">
      <p v-if="!loading && !enriching">{{ visibleApps.length }} 个结果 · 点击应用查看详情</p>
      <div class="application-list-actions">
      <el-button size="small" type="primary" plain data-guide="leftovers" :disabled="loading" title="卸载后可能还有文件留下，去核对容易漏掉的内容；不会自动删除。" @click="emit('leftovers')">查看卸载残留</el-button>
      <el-button class="application-load-action" size="small" type="primary" :disabled="loading || enriching" @click="emit('refresh')">刷新应用</el-button>
      </div>
    </div>
    <ScanProgress v-if="loading || enriching" :playable="loading" :label="loading ? '正在读取应用记录…' : '已显示安装记录，正在补充应用包、图标和用途…'" />
    <p v-for="warning in warnings" :key="warning" class="application-warning" role="status">{{ warning }}</p>
    <p v-if="unknownCount" class="size-note">{{ unknownCount }} 个应用的大小尚未完整确认；安装记录中的大小可能不含聊天记录、下载内容等个人数据。</p>
    <div class="application-workbench" :class="{ 'has-selection': selectedApp && !loading }">
    <div v-if="!loading && visibleApps.length === 0" class="workspace-empty">{{ enriching ? '正在读取其他应用来源…' : '没有找到符合条件的应用。' }}</div>
    <div v-else-if="!loading" class="application-results" tabindex="0" role="region" aria-label="应用清单">
    <section v-for="section in applicationSections" :key="section.key" class="application-section">
      <button v-if="section.supplementary" type="button" class="candidate-heading" :aria-expanded="showCandidates" @click="showCandidates = !showCandidates">{{ showCandidates ? '⌄' : '›' }} 补充发现 {{ section.items.length }} 个程序 · 未找到对应安装记录</button>
      <div v-if="!section.supplementary || showCandidates" class="application-list readable-table">
      <section v-for="group in section.groups" :key="group.key" class="application-purpose-group">
      <header v-if="usePurposeGroups" class="application-purpose-heading"><h3>{{ group.label }}</h3><span>{{ group.items.length }} 项</span></header>
      <article v-for="app in group.items" :key="appKey(app)" class="application-row" :class="{ selected: expandedAppId === appKey(app) }">
        <div class="application-row-summary data-row" @click="toggleApp(app)">
        <div class="application-ident data-cell" :title="locationOf(app) || '系统未提供安装位置'">
          <img v-if="hasIcon(app)" class="application-icon" :src="app.iconDataUrl" alt="" @error="iconLoadFailed(app)" />
          <span v-else class="application-icon application-icon-fallback" aria-hidden="true">{{ initials(app.name) }}</span>
          <div class="application-main">
            <span class="application-title-line">
              <button type="button" class="application-expand data-title" :title="app.name" :aria-expanded="expandedAppId === appKey(app)" @click.stop="toggleApp(app)">{{ app.name }}</button>
              <span v-if="app.publisher" class="application-publisher">{{ app.publisher }}</span>
            </span>
          </div>
        </div>
        <div class="data-cell application-size" :title="sizeLabel(app)"><strong class="data-size">{{ app.sizeScope === 'shared-directory' ? '共用' : size(bytesOf(app)) }}</strong><span v-if="sizeNote(app)" class="data-subtitle">{{ sizeNote(app) }}</span></div>
        </div>

      </article>
      </section>
    </div>
    </section>
    </div>
    <template v-if="!loading" v-for="app in selectedApp ? [selectedApp] : []" :key="appKey(app)">
        <aside class="application-details" :aria-label="app.name + '的用途与信息'">
          <header class="application-detail-hero"><img v-if="hasIcon(app)" class="application-detail-icon" :src="app.iconDataUrl" alt="" @error="iconLoadFailed(app)" /><span v-else class="application-detail-icon application-icon-fallback" aria-hidden="true">{{ initials(app.name) }}</span><h3>{{ app.name }}</h3><p>{{ app.publisher || '发布者未提供' }}</p><strong>{{ sizeLabel(app) }}</strong><span v-if="app.identityVerified === false" class="candidate-note">未找到对应安装记录</span></header>
          <div class="application-detail-content">
            <div class="data-cell"><p class="application-purpose-copy data-subtitle">{{ plainLanguage(app.purposeSummary || (enriching ? '正在补充用途分析…' : app.identitySourceLabel || '具体用途尚未确认')) }}</p><span class="data-path">{{ locationOf(app) || '系统未提供安装位置' }}</span>
            <dl class="application-metadata">
              <dt>版本</dt><dd class="data-ellipsis">{{ app.version || '未提供' }}</dd>
              <dt>类型</dt><dd>{{ app.architectureLabel || app.softwareTypeLabel || '—' }}</dd>
              <dt>安装日期</dt><dd>{{ installDate(app.installed) || '未提供' }}</dd>
              <dt>来源</dt><dd>{{ sourceLabel(app) }}</dd>
            </dl>
            </div>
        <div class="application-actions data-actions">
          <FileActionMenu :context="app.name">
          <el-button size="small" :disabled="!locationOf(app)" @click="emit('location', locationOf(app))">位置</el-button>
          <LocalExplainButton v-if="app.identityVerified === true || locationOf(app)" :path="locationOf(app)" :application-id="app.identityVerified === true ? app.id : ''" label="分析" />
          <ApplicationUninstallButton v-if="app.uninstallAvailable" :name="app.name" :reference="{ source: 'applications', id: app.id }" />
          </FileActionMenu>
        </div>
          </div>
        </aside>
    </template>
    </div>
  </section>
</template>

<style scoped>
.application-manager{color:var(--text)}
.application-load-state{display:flex;flex-direction:column;align-items:flex-start;gap:6px;margin:10px 0;color:var(--muted);font-size:12px}.application-load-state p{margin:0}.application-load-action{margin-left:0}.application-warning{padding:8px 10px;color:#946118;background:#fff6e5;font-size:12px;border-radius:6px}.application-section+.application-section{margin-top:16px}.candidate-heading{display:block;width:100%;border:1px solid var(--line);border-radius:6px;padding:10px 12px;background:#edf5f2;color:#236854;text-align:left;font:inherit;font-size:12px;cursor:pointer}.candidate-heading:focus-visible{outline:2px solid var(--green-soft)}.candidate-heading+.application-list{margin-top:7px}.application-secondary{margin-top:16px}
.application-heading-side{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.application-summary{display:grid;grid-template-columns:auto auto;align-items:baseline;gap:2px 7px;text-align:right}.application-summary strong{font-size:14px}.application-summary span{color:var(--muted);font-size:12px}
.application-toolbar{display:grid;grid-template-columns:minmax(220px,1fr) 140px 150px 160px;gap:9px;margin-bottom:8px}.size-note{margin:8px 0 12px;color:var(--muted);font-size:12px}
.application-list{--data-min-width:0;--data-columns:minmax(0,1fr) 110px 65px}.application-ident{display:flex;align-items:center;gap:12px;min-width:0}.application-icon{width:32px;height:32px;flex:0 0 32px;border-radius:5px;object-fit:contain}.application-icon-fallback{display:grid;place-items:center;background:var(--panel-2);color:var(--accent);font-weight:600}.application-main{min-width:0;flex:1}.application-actions :deep(.el-button+.el-button){margin-left:0}
.application-purpose-group+.application-purpose-group{margin-top:18px}.application-purpose-heading{display:flex;align-items:center;justify-content:space-between;gap:14px;color:var(--muted);font-size:12px;margin:14px 0 8px}.application-purpose-heading h3{margin:0;font-size:12px;font-weight:500}.application-row-summary.data-row{min-width:0;min-height:80px;padding:var(--row-pad) 0;gap:16px;background:none}.application-expand{display:block;width:100%;padding:0;border:0;background:none;color:var(--text);font:inherit;text-align:left;cursor:pointer}.application-expand:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.application-row-summary .data-subtitle{margin-top:4px}.application-size{text-align:right}.application-details{margin:0 0 12px 44px;padding:15px 16px;background:#f1f4fc;border-radius:5px}.application-detail-content{display:grid;grid-template-columns:minmax(0,1fr) 64px;align-items:start;gap:24px}.application-purpose-copy.data-subtitle{margin:0;font-size:12px;color:var(--text);line-height:1.65}.application-metadata{display:grid;grid-template-columns:60px minmax(0,1fr);gap:5px 8px;margin:10px 0 0;font-size:12px;line-height:1.65}.application-metadata dt{color:var(--muted)}.application-metadata dd{margin:0;overflow-wrap:anywhere}.application-actions{margin-top:0;justify-content:flex-end}.application-details .data-path{margin-top:8px}.application-details .data-ellipsis{font-size:12px}
@media(max-width:900px){.application-toolbar{grid-template-columns:1fr 1fr}}
@media(max-width:620px){.application-heading{align-items:flex-start;flex-direction:column}.application-summary{text-align:left}.application-toolbar{grid-template-columns:1fr}}
@media(max-width:760px){.application-detail-content{gap:12px}.application-row-summary.data-row{gap:9px;grid-template-columns:minmax(0,1fr) 90px 52px}.application-details{margin-left:0}.application-toolbar{grid-template-columns:1fr 1fr}.application-heading{gap:12px}}
</style>
<style scoped>
.candidate-heading{background:var(--panel-2);color:var(--text);border-color:var(--line)}
</style>

<style scoped>
.application-results{max-height:calc(100dvh - 280px);min-height:240px;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable;padding-right:10px}.application-results:focus-visible{outline:2px solid var(--accent);outline-offset:3px}.application-purpose-heading,.candidate-heading{position:sticky;top:0;z-index:2;background:var(--panel-2)}.application-load-state{flex-direction:row;justify-content:space-between;align-items:center;gap:16px;margin:12px 0 20px}.application-summary{gap:3px 9px}.application-summary strong{font-size:20px}.application-icon{width:40px;height:40px;flex-basis:40px}
@media(max-width:760px){.application-results{max-height:65dvh}.application-load-state{flex-wrap:wrap}}
</style>

<style scoped>
.application-manager{min-height:0}.application-heading{gap:18px;margin-bottom:22px}.application-summary{display:flex;gap:6px 10px;align-items:baseline;flex-wrap:wrap;text-align:left}.application-summary strong{font-size:22px;font-weight:500}.application-summary span{font-size:11px}.application-workbench{display:grid;grid-template-columns:minmax(0,1fr);flex:1;min-height:200px;overflow:auto;overscroll-behavior:contain;gap:28px;align-items:stretch}.application-workbench.has-selection{grid-template-columns:minmax(0,1fr) minmax(280px,32%)}.application-workbench>.application-results{min-height:0;max-height:none;height:100%;padding-right:10px}.application-row-summary.data-row{min-height:76px;grid-template-columns:minmax(0,1fr) 90px 48px;padding-block:14px;gap:12px}.application-row.selected{background:var(--accent-soft)}.application-main .data-title{font-size:13px;line-height:1.6}.application-main .data-subtitle{font-size:11px}.application-size .data-size{font-size:13px}.application-list-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}.application-list-actions :deep(.el-button+.el-button){margin-left:0}.application-load-state{margin:2px 0 18px}.application-load-state p{font-size:11px}.application-workbench>.application-details{min-width:0;min-height:0;max-height:100%;overflow-y:auto;scrollbar-width:thin;overscroll-behavior:contain;margin:0;padding:24px 20px;border-left:1px solid var(--line);border-radius:12px;background:var(--panel-2)}.application-detail-hero{display:flex;flex-direction:column;align-items:flex-start;gap:10px;margin-bottom:24px}.application-detail-icon{width:60px;height:60px;border-radius:12px;object-fit:contain}.application-detail-hero .application-icon-fallback{background:var(--accent-soft);color:var(--accent);font-size:22px}.application-detail-hero h3{margin:4px 0 0;font-size:17px;font-weight:600;line-height:1.5;overflow-wrap:anywhere}.application-detail-hero p{margin:0;font-size:11px;color:var(--muted);line-height:1.6}.application-detail-hero>strong{margin-top:9px;font-size:28px;font-weight:500;line-height:1.3;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.application-detail-content{grid-template-columns:minmax(0,1fr);gap:20px}.application-details .data-path{font-size:11px;line-height:1.7}.application-actions{justify-content:flex-start}.candidate-note{font-size:11px;color:var(--amber)}
@media(max-width:1050px){.application-workbench.has-selection{grid-template-columns:minmax(0,1fr) minmax(250px,35%);gap:18px}.application-toolbar{grid-template-columns:1fr 1fr}.application-row-summary.data-row{gap:8px;grid-template-columns:minmax(0,1fr) 76px 42px}}
@media(max-width:850px){.application-workbench.has-selection{grid-template-columns:minmax(0,1fr);gap:20px}.application-workbench{display:block}.application-workbench>.application-results{max-height:45dvh;height:auto;min-height:180px}.application-workbench>.application-details{max-height:50dvh;margin-top:20px;min-height:180px}.application-detail-hero{display:grid;grid-template-columns:60px minmax(0,1fr);gap:6px 16px}.application-detail-icon{grid-row:1/4}.application-detail-hero>strong{grid-column:1/-1}.application-heading-side{width:100%}}
</style>

<style scoped>
/* 行内只留名称、发布者、大小；其余信息进右侧详情。名称可点，整行也可点。 */
.application-row-summary.data-row{grid-template-columns:minmax(0,1fr) 90px;cursor:pointer;min-height:54px;padding-block:10px}
.application-title-line{display:flex;align-items:baseline;gap:8px;min-width:0}
.application-expand{display:inline-block;width:auto;min-width:0}
.application-publisher{color:var(--muted);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
@media(max-width:1050px){.application-row-summary.data-row{grid-template-columns:minmax(0,1fr) 76px}}
@media(max-width:760px){.application-row-summary.data-row{grid-template-columns:minmax(0,1fr) 90px}}
</style>
