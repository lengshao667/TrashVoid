<script setup>
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElSwitch } from 'element-plus'
import 'element-plus/es/components/switch/style/css'
import { ArrowLeft, Refresh, Setting } from '@element-plus/icons-vue'
import { locatePath } from '../utils/file-actions.mjs'

const emit = defineEmits(['back'])
const api = window.trashVoidAPI
const loading = ref(false)
const error = ref('')
const items = ref([])
const filter = ref('all')
const query = ref('')
const toggling = ref(new Set())

const mockItems = [
  { id: 'mock-1', name: 'Steam', displayName: 'Steam', command: '"D:\\Steam\\steam.exe" -silent', executablePath: 'D:\\Steam\\steam.exe', scope: 'user', sourceKind: 'run', sourceLabel: '当前用户（注册表）', enabled: true, protected: false, canToggle: true, toggleNote: '' },
  { id: 'mock-2', name: 'SecurityHealth', displayName: 'SecurityHealth', command: 'C:\\Windows\\System32\\SecurityHealthSystray.exe', executablePath: 'C:\\Windows\\System32\\SecurityHealthSystray.exe', scope: 'machine', sourceKind: 'run', sourceLabel: '本机所有用户（注册表）', enabled: true, protected: true, canToggle: false, toggleNote: '系统或安全组件，建议保持开启' }
]

const enabledCount = computed(() => items.value.filter(item => item.enabled).length)
const disabledCount = computed(() => items.value.filter(item => !item.enabled).length)

const filteredItems = computed(() => {
  const needle = query.value.trim().toLowerCase()
  return items.value.filter(item => {
    if (filter.value === 'enabled' && !item.enabled) return false
    if (filter.value === 'disabled' && item.enabled) return false
    if (!needle) return true
    return `${item.displayName} ${item.name} ${item.command} ${item.sourceLabel}`.toLowerCase().includes(needle)
  })
})

async function load() {
  loading.value = true
  error.value = ''
  try {
    if (!api?.listStartupItems) { items.value = mockItems; return }
    const result = await api.listStartupItems()
    items.value = Array.isArray(result?.items) ? result.items : []
  } catch (e) {
    error.value = e.message || '未能读取开机启动项，请重试。'
  } finally {
    loading.value = false
  }
}

async function handleToggle(item, nextEnabled) {
  if (!item.canToggle || toggling.value.has(item.id)) return
  toggling.value.add(item.id)
  const previous = item.enabled
  item.enabled = nextEnabled
  try {
    if (api?.toggleStartupItem) {
      const updated = await api.toggleStartupItem(item.id, nextEnabled)
      item.enabled = updated.enabled
    }
    ElMessage.success(nextEnabled ? `已开启「${item.displayName}」开机自启` : `已禁用「${item.displayName}」开机自启`)
  } catch (e) {
    item.enabled = previous
    ElMessage.error(e.message || '启动项状态未能更新。')
  } finally {
    toggling.value.delete(item.id)
  }
}

async function openSystemSettings() {
  try { await api?.openWindowsStartupSettings?.() }
  catch { ElMessage.error('暂时无法打开 Windows 启动设置。') }
}

function locate(item) {
  if (item.executablePath) return locatePath(item.executablePath)
}

onMounted(load)
</script>

<template>
  <main class="startup-page workspace-page">
    <section class="workspace-panel">
      <header class="workspace-heading startup-heading">
        <div class="startup-title-row">
          <button type="button" class="startup-back" @click="emit('back')">
            <el-icon aria-hidden="true"><ArrowLeft /></el-icon>返回更多
          </button>
          <h1>开机启动项</h1>
        </div>
        <div class="startup-actions">
          <el-button size="small" :loading="loading" @click="load"><el-icon aria-hidden="true"><Refresh /></el-icon>刷新</el-button>
          <el-button size="small" @click="openSystemSettings"><el-icon aria-hidden="true"><Setting /></el-icon>系统启动设置</el-button>
        </div>
      </header>

      <p class="startup-lead">与 Windows 任务管理器同步状态，关闭不会删除原程序或快捷方式，随时可重新打开。</p>

      <div class="startup-toolbar">
        <div class="startup-filters" role="tablist" aria-label="启动项筛选">
          <button type="button" role="tab" :aria-selected="filter === 'all'" :class="{ active: filter === 'all' }" @click="filter = 'all'">全部 {{ items.length }}</button>
          <button type="button" role="tab" :aria-selected="filter === 'enabled'" :class="{ active: filter === 'enabled' }" @click="filter = 'enabled'">已开启 {{ enabledCount }}</button>
          <button type="button" role="tab" :aria-selected="filter === 'disabled'" :class="{ active: filter === 'disabled' }" @click="filter = 'disabled'">已禁用 {{ disabledCount }}</button>
        </div>
        <input v-model="query" type="search" class="startup-search" placeholder="筛选名称或来源…" aria-label="筛选启动项" />
      </div>

      <p v-if="error" class="startup-error" role="alert">{{ error }}</p>

      <div class="startup-list data-table readable-table" role="region" aria-label="开机启动项清单">
        <div class="data-head startup-head">
          <span>应用与启动项</span>
          <span>状态</span>
          <span>操作</span>
        </div>
        <div class="startup-rows">
          <div v-if="loading && !items.length" class="data-empty">正在读取 Windows 开机启动项…</div>
          <template v-else-if="filteredItems.length">
            <article v-for="item in filteredItems" :key="item.id" class="data-row startup-row">
              <div class="data-cell startup-info">
                <div class="startup-name-line">
                  <strong class="data-title">{{ item.displayName }}</strong>
                  <span class="startup-badge">{{ item.sourceLabel }}</span>
                  <span v-if="item.protected" class="startup-badge startup-badge-safe">建议保留</span>
                </div>
                <span v-if="!item.executablePath && item.command" class="data-path" :title="item.command">{{ item.command }}</span>
                <span v-if="item.toggleNote" class="startup-note">{{ item.toggleNote }}</span>
              </div>
              <div class="data-cell startup-switch-cell">
                <el-switch
                  :model-value="item.enabled"
                  :disabled="!item.canToggle || toggling.has(item.id)"
                  :loading="toggling.has(item.id)"
                  :aria-label="`${item.displayName} 开机自启开关`"
                  @change="value => handleToggle(item, Boolean(value))"
                />
                <span class="startup-state-text">{{ item.enabled ? '已开启' : '已禁用' }}</span>
              </div>
              <div class="data-cell data-actions">
                <el-button size="small" :disabled="!item.executablePath" @click="locate(item)">位置</el-button>
              </div>
            </article>
          </template>
          <p v-else class="data-empty">没有符合条件的开机启动项。</p>
        </div>
      </div>
    </section>
  </main>
</template>

<style scoped>
.startup-page.workspace-page{height:100dvh;min-height:0;padding-bottom:16px;overflow:hidden}
.startup-page>.workspace-panel{display:flex;flex-direction:column;flex:1 1 auto;height:100%;min-height:0;overflow:hidden}
.startup-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;flex-shrink:0;margin-bottom:6px}
.startup-title-row{display:flex;align-items:center;gap:12px}
.startup-back{display:inline-flex;align-items:center;gap:4px;padding:5px 10px;border:1px solid var(--line);border-radius:8px;background:#fff;color:var(--text);font:inherit;font-size:12px;cursor:pointer}
.startup-back:hover{border-color:var(--accent);color:var(--accent)}
.startup-actions{display:flex;gap:8px;align-items:center}
.startup-actions :deep(.el-button){display:inline-flex;align-items:center;gap:4px}
.startup-lead{flex-shrink:0;margin:0 0 14px;font-size:12px;color:var(--muted);line-height:1.6}
.startup-toolbar{flex-shrink:0;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px}
.startup-filters{display:inline-grid;grid-auto-flow:column;grid-auto-columns:1fr;padding:3px;background:var(--fill,#eef1f6);border-radius:10px}
.startup-filters button{border:0;border-radius:7.5px;padding:7px 18px;background:transparent;color:var(--muted);font:inherit;font-size:13px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background-color .16s cubic-bezier(0.22,1,0.36,1),color .16s cubic-bezier(0.22,1,0.36,1),box-shadow .16s cubic-bezier(0.22,1,0.36,1)}.startup-filters button:hover{color:var(--text)}.startup-filters button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.startup-filters button.active{background:#fff;color:var(--text);font-weight:600;box-shadow:0 1px 3px rgba(15,23,42,.08),0 0 0 .5px rgba(15,23,42,.06)}
.startup-search{width:220px;max-width:100%;height:32px;padding:0 12px;border:1px solid var(--line);border-radius:9px;background:#fff;color:var(--text);font:inherit;font-size:12px;outline:none}
.startup-search:focus{border-color:var(--accent)}
.startup-error{flex-shrink:0;margin:0 0 12px;font-size:12px;color:var(--red)}
.startup-list{display:flex;flex-direction:column;flex:1 1 0;min-height:0;overflow:hidden;--data-columns:minmax(0,1fr) 120px 84px}
.startup-head{position:static;flex-shrink:0;display:grid;grid-template-columns:var(--data-columns);align-items:center;gap:16px;padding:10px 16px;border-bottom:1px solid var(--line);background:#f7f8fa}
.startup-rows{flex:1 1 auto;min-height:0;overflow-y:auto;scrollbar-gutter:stable;overscroll-behavior:contain;background:#ffffff}
.startup-row{display:grid;grid-template-columns:var(--data-columns);align-items:center;gap:16px;padding:14px 16px}
.startup-info{display:flex;flex-direction:column;gap:4px;min-width:0}
.startup-name-line{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.startup-badge{font-size:11px;padding:1px 7px;border-radius:999px;background:var(--panel-2);color:var(--muted);white-space:nowrap}
.startup-badge-safe{background:rgba(0,47,167,.08);color:var(--accent)}
.startup-note{font-size:11.5px;color:var(--muted)}
.startup-switch-cell{display:flex;align-items:center;gap:8px}
.startup-state-text{font-size:12px;color:var(--muted);white-space:nowrap}
@media(max-width:1050px){.startup-page.workspace-page{padding-bottom:12px}}
</style>
