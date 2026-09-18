<script setup>
import { computed, ref } from 'vue'
import AiExplainButton from './AiExplainButton.vue'

const props = defineProps({
  apps: { type: Array, default: () => [] },
  leftovers: { type: Array, default: () => [] },
  loading: Boolean,
  transferLoadingId: { type: String, default: '' },
  transferBusy: Boolean
})
const emit = defineEmits(['location', 'transfer', 'uninstall', 'remove-leftover'])
const query = ref('')
const purpose = ref('all')
const drive = ref('all')
const order = ref('size-desc')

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
  if (app.sizeScope === 'registry-estimate') return `系统登记约 ${size(bytes)}`
  return size(bytes)
}
function locationOf(app) { return app.location || app.shortcutPath || app.path || '' }
function driveOf(app) { return locationOf(app).match(/^([A-Za-z]:)/)?.[1].toUpperCase() || '' }
function installDate(value) {
  const text = String(value || '')
  return /^\d{8}$/.test(text) ? `${text.slice(0, 4)}/${Number(text.slice(4, 6))}/${Number(text.slice(6, 8))}` : text
}
function initials(name) { return String(name || '应用').trim().slice(0, 1).toUpperCase() }
function moreAction(command, app) {
  if (command === 'transfer') emit('transfer', app)
  if (command === 'uninstall') emit('uninstall', app)
}

const purposeOptions = computed(() => {
  const values = new Map()
  for (const app of props.apps) values.set(app.purposeCategory || 'software', app.purposeLabel || '其他应用')
  return [...values].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
})
const driveOptions = computed(() => [...new Set(props.apps.map(driveOf).filter(Boolean))].sort())
const knownBytes = computed(() => props.apps.reduce((sum, app) => sum + (bytesOf(app) || 0), 0))
const unknownCount = computed(() => props.apps.filter(app => bytesOf(app) == null || app.sizePartial).length)
const visibleApps = computed(() => {
  const needle = query.value.trim().toLocaleLowerCase('zh-CN')
  const rows = props.apps.filter(app => {
    const searchable = [app.name, app.publisher, app.purposeLabel, app.purposeSummary, locationOf(app)].join(' ').toLocaleLowerCase('zh-CN')
    return (!needle || searchable.includes(needle)) &&
      (purpose.value === 'all' || (app.purposeCategory || 'software') === purpose.value) &&
      (drive.value === 'all' || driveOf(app) === drive.value)
  })
  return [...rows].sort((a, b) => {
    if (order.value === 'name') return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN')
    const delta = (bytesOf(b) ?? -1) - (bytesOf(a) ?? -1)
    return delta || String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN')
  })
})
</script>

<template>
  <section class="application-manager">
    <header class="application-heading">
      <div>
        <h2>应用管理</h2>
        <p>按 Windows 安装记录和可启动程序识别，再补充用途与空间说明。</p>
      </div>
      <div class="application-summary" aria-label="应用统计">
        <strong>{{ apps.length }}</strong><span>个应用</span>
        <strong>{{ size(knownBytes) }}</strong><span>已统计空间</span>
      </div>
    </header>

    <div class="application-toolbar" aria-label="筛选应用">
      <el-input v-model="query" clearable placeholder="搜索应用、用途或发布者" aria-label="搜索应用" />
      <el-select v-model="drive" aria-label="按磁盘筛选"><el-option label="所有磁盘" value="all"/><el-option v-for="item in driveOptions" :key="item" :label="item" :value="item"/></el-select>
      <el-select v-model="purpose" aria-label="按用途筛选"><el-option label="所有用途" value="all"/><el-option v-for="item in purposeOptions" :key="item.value" :label="item.label" :value="item.value"/></el-select>
      <el-select v-model="order" aria-label="应用排序"><el-option label="大小从大到小" value="size-desc"/><el-option label="名称排序" value="name"/></el-select>
    </div>

    <p v-if="unknownCount" class="size-note">{{ unknownCount }} 个应用的大小来自部分统计或系统未登记，排序时放在已知大小之后。</p>
    <el-skeleton v-if="loading" :rows="5" animated />
    <div v-else-if="visibleApps.length === 0" class="application-empty">没有找到符合条件的应用。</div>
    <div v-else class="application-list">
      <article v-for="app in visibleApps" :key="app.id || app.name" class="application-row">
        <img v-if="app.iconDataUrl" class="application-icon" :src="app.iconDataUrl" alt="" />
        <span v-else class="application-icon application-icon-fallback" aria-hidden="true">{{ initials(app.name) }}</span>
        <div class="application-main">
          <div class="application-name"><strong>{{ app.name }}</strong><span>{{ app.purposeLabel || '其他应用' }}</span></div>
          <p>{{ app.purposeSummary || '这是已安装的应用，暂时无法仅凭本机信息确定具体用途。' }}</p>
          <div class="application-meta">
            <span v-if="app.version">版本 {{ app.version }}</span><span v-if="app.publisher">{{ app.publisher }}</span><span v-if="app.installed">安装于 {{ installDate(app.installed) }}</span>
          </div>
          <span class="application-path" :title="locationOf(app)">{{ locationOf(app) || '系统未提供安装位置' }}</span>
        </div>
        <div class="application-space"><strong>{{ sizeLabel(app) }}</strong></div>
        <div class="application-actions">
          <el-button size="small" :disabled="!locationOf(app)" @click="emit('location', locationOf(app))">查看位置</el-button>
          <AiExplainButton v-if="locationOf(app)" :path="locationOf(app)" />
          <el-dropdown :disabled="transferBusy" @command="moreAction($event, app)">
            <el-button size="small" :loading="transferLoadingId === app.id">更多</el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="transfer">辅助迁移</el-dropdown-item>
                <el-dropdown-item v-if="app.uninstallAvailable" command="uninstall">打开卸载设置</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
        </div>
      </article>
    </div>

    <details v-if="leftovers.length" class="leftovers-block">
      <summary>另外发现 {{ leftovers.length }} 个可能的卸载残留</summary>
      <p>这些不是已安装应用。确认对应应用已经卸载后，再单独处理。</p>
      <div v-for="item in leftovers" :key="item.id || item.path" class="leftover-row">
        <div><strong>{{ item.name }}</strong><span>{{ item.path }}</span></div>
        <span>{{ size(bytesOf(item)) }}</span>
        <el-button size="small" @click="emit('location', item.path)">位置</el-button>
        <el-button size="small" @click="emit('remove-leftover', item)">移入回收站</el-button>
      </div>
    </details>
  </section>
</template>

<style scoped>
.application-manager{color:var(--text)}
.application-heading{display:flex;align-items:flex-end;justify-content:space-between;gap:24px;margin-bottom:18px}.application-heading h2{margin:0 0 5px;font-size:24px}.application-heading p{margin:0;color:var(--muted);font-size:13px}.application-summary{display:grid;grid-template-columns:auto auto;align-items:baseline;gap:2px 7px;text-align:right}.application-summary strong{font-size:16px}.application-summary span{color:var(--muted);font-size:12px}
.application-toolbar{display:grid;grid-template-columns:minmax(220px,1fr) 140px 150px 160px;gap:9px;margin-bottom:8px}.size-note{margin:8px 0 12px;color:var(--muted);font-size:12px}.application-empty{padding:36px;text-align:center;color:var(--muted)}
.application-list{display:flex;flex-direction:column;border-top:1px solid #e7edf4}.application-row{display:grid;grid-template-columns:42px minmax(0,1fr) 150px 190px;align-items:center;gap:13px;padding:14px 2px;border-bottom:1px solid #e7edf4}.application-icon{width:36px;height:36px;border-radius:8px;object-fit:contain}.application-icon-fallback{display:grid;place-items:center;background:#e9f8f4;color:#178d70;font-weight:800}.application-main{min-width:0}.application-name{display:flex;align-items:center;gap:8px}.application-name>span{padding:2px 7px;border-radius:999px;background:#edf8f5;color:#148167;font-size:11px;font-weight:700}.application-main p{margin:4px 0;color:#34475c;font-size:13px;line-height:1.45}.application-meta{display:flex;flex-wrap:wrap;gap:4px 12px;color:var(--muted);font-size:11px}.application-path{display:block;overflow:hidden;margin-top:3px;color:#8190a2;font-size:11px;text-overflow:ellipsis;white-space:nowrap}.application-space{display:flex;align-items:flex-end;flex-direction:column;gap:3px;text-align:right}.application-space strong{font-size:13px}.application-space span{color:var(--muted);font-size:11px}.application-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px}.application-actions :deep(.el-button+.el-button){margin-left:0}
.leftovers-block{margin-top:18px;padding:13px 15px;border:1px solid #efdcae;border-radius:8px;background:#fffcf4}.leftovers-block>summary{cursor:pointer;font-weight:700}.leftovers-block>p{color:var(--muted);font-size:12px}.leftover-row{display:grid;grid-template-columns:minmax(0,1fr) auto auto auto;align-items:center;gap:8px;padding:9px 0;border-top:1px solid #f0e4c7}.leftover-row div{min-width:0}.leftover-row div span{display:block;overflow:hidden;color:var(--muted);font-size:11px;text-overflow:ellipsis;white-space:nowrap}
@media(max-width:900px){.application-toolbar{grid-template-columns:1fr 1fr}.application-row{grid-template-columns:42px minmax(0,1fr) 130px}.application-actions{grid-column:2/-1;justify-content:flex-start}}
@media(max-width:620px){.application-heading{align-items:flex-start;flex-direction:column}.application-summary{text-align:left}.application-toolbar{grid-template-columns:1fr}.application-row{grid-template-columns:38px minmax(0,1fr)}.application-space{grid-column:2;align-items:flex-start;text-align:left}.application-actions{grid-column:2}.leftover-row{grid-template-columns:1fr auto}.leftover-row .el-button{grid-column:auto}}
</style>
