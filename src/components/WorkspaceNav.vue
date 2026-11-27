<script setup>
import { computed } from 'vue'
import { Search, View, Delete, Setting, MoreFilled, Brush, PieChart, TrendCharts, Grid, FolderDelete, Tools } from '@element-plus/icons-vue'
import MascotDock from './MascotDock.vue'

const props = defineProps({
  active: { type: String, default: 'clean' },
  cleanSection: { type: String, default: 'daily' },
  cleanWorkspace: Boolean,
  drives: { type: Array, default: () => [] },
  drive: { type: String, default: 'C:' },
  driveEnabled: Boolean,
  disabled: Boolean,
  toolsExpanded: Boolean
})
const emit = defineEmits(['navigate', 'clean-section', 'update:drive'])
const mainItems = [
  { key: 'search', label: '搜索', icon: Search },
  { key: 'identify', label: '文件识别', icon: View, guide: 'inspect' },
  { key: 'recycle', label: '回收站', icon: Delete },
  { key: 'settings', label: '设置', icon: Setting },
  { key: 'more', label: '更多', icon: MoreFilled }
]
const cleanItems = [
  { key: 'daily', label: '日常清理', icon: Brush },
  { key: 'space', label: '空间', icon: PieChart },
  { key: 'apps', label: '应用', icon: Grid },
  { key: 'leftovers', label: '卸载残留', icon: FolderDelete },
  { key: 'monitor', label: '磁盘监管', icon: TrendCharts }
]
const outerCleanItems = cleanItems.filter(item => item.key !== 'space')
const toolCleanItems = cleanItems.filter(item => item.key === 'space')
const toolItems = mainItems.filter(item => ['search', 'identify', 'recycle'].includes(item.key))
const showDrive = computed(() => props.cleanWorkspace && props.driveEnabled && props.drives.length > 0)
</script>

<template>
  <aside class="workspace-nav" aria-label="功能导航">
      <button class="workspace-brand" type="button" :disabled="disabled" @click="emit('navigate', 'clean')">
        <span class="workspace-brand-mark" aria-hidden="true">TV</span>
        <strong>TrashVoid</strong>
      </button>
      <label v-if="showDrive" class="workspace-drive" data-guide="drive">
        <span class="workspace-label">磁盘</span>
        <span class="workspace-drive-control">
          <span class="workspace-drive-pill" aria-hidden="true">
            <span>{{ drive }}</span>
            <svg viewBox="0 0 10 6" width="10" height="6"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </span>
          <select :value="drive" :disabled="disabled" aria-label="当前磁盘"
            @change="emit('update:drive', $event.target.value)">
            <option v-for="item in drives" :key="item.letter" :value="item.letter">{{ item.letter }}</option>
          </select>
        </span>
      </label>
      <span class="workspace-section-label">整理</span>
      <nav class="workspace-subnav" aria-label="清理功能">
        <button v-for="item in outerCleanItems" :key="item.key" type="button" :aria-label="item.label" :title="item.label"
          :data-guide="item.key === 'daily' ? undefined : item.key"
          :class="{ active: active === 'clean' && cleanSection === item.key }" :aria-current="active === 'clean' && cleanSection === item.key ? 'page' : undefined"
          :disabled="disabled" @click="emit('clean-section', item.key)">
          <el-icon :size="16"><component :is="item.icon" /></el-icon><span class="workspace-label">{{ item.label }}</span>
        </button>
      </nav>
      <nav class="workspace-nav-links workspace-more" aria-label="更多功能">
        <button type="button" data-guide="more" aria-label="更多" title="更多" :class="{ active: active === 'more' }"
          :aria-current="active === 'more' ? 'page' : undefined" :disabled="disabled" @click="emit('navigate', 'more')">
          <el-icon :size="16"><MoreFilled /></el-icon><span class="workspace-label">更多</span>
        </button>
      </nav>
      <details class="workspace-tools" :open="toolsExpanded || ['search', 'identify', 'recycle'].includes(active) || (active === 'clean' && cleanSection === 'space')">
      <summary aria-label="工具"><el-icon :size="16"><Tools /></el-icon><span class="workspace-label">工具</span></summary>
      <nav class="workspace-subnav" aria-label="空间查看工具"><button v-for="item in toolCleanItems" :key="item.key" type="button" :aria-label="item.label" :title="item.label" :data-guide="item.key" :class="{ active: active === 'clean' && cleanSection === item.key }" :aria-current="active === 'clean' && cleanSection === item.key ? 'page' : undefined" :disabled="disabled" @click="emit('clean-section', item.key)"><el-icon :size="16"><component :is="item.icon" /></el-icon><span class="workspace-label">{{ item.label }}</span></button></nav>
      <nav class="workspace-nav-links" aria-label="工具功能">
        <button v-for="item in toolItems" :key="item.key" type="button" :data-guide="item.guide || item.key" :aria-label="item.label" :title="item.label"
          :class="{ active: active === item.key }" :aria-current="active === item.key ? 'page' : undefined"
          :disabled="disabled" @click="emit('navigate', item.key)">
          <el-icon :size="16"><component :is="item.icon" /></el-icon><span class="workspace-label">{{ item.label }}</span>
        </button>
      </nav>
      </details>
      <div class="workspace-mascot"><MascotDock /></div>
      <nav class="workspace-nav-links workspace-nav-tail" aria-label="其余功能">
        <button v-for="item in mainItems.filter(item => item.key === 'settings')" :key="item.key" type="button" :data-guide="item.guide || item.key" :aria-label="item.label" :title="item.label"
          :class="{ active: active === item.key }" :aria-current="active === item.key ? 'page' : undefined"
          :disabled="disabled" @click="emit('navigate', item.key)">
          <el-icon :size="16"><component :is="item.icon" /></el-icon><span class="workspace-label">{{ item.label }}</span>
        </button>
      </nav>
  </aside>
</template>

<style scoped>
/* macOS-style floating glass sidebar. Accent-tinted icons, white pill for the
   current page, hairline edge instead of a heavy card shadow. */
.workspace-nav{position:fixed;inset:16px auto 16px 16px;width:calc(var(--sidebar-width) - 32px);z-index:20;display:flex;flex-direction:column;padding:24px 10px 16px;border-radius:var(--floating-radius);background:var(--sidebar-bg);box-shadow:var(--floating-shadow);color:var(--label);overflow-y:auto;scrollbar-width:none}
.workspace-nav::-webkit-scrollbar{display:none}
.workspace-brand{display:flex;align-items:center;gap:9px;flex:0 0 auto;padding:0 8px 26px;border:0;background:none;color:var(--label);font:inherit;cursor:pointer;text-align:left}
.workspace-brand strong{font-family:var(--font-display);font-size:16px;font-weight:600;letter-spacing:-.02em}
.workspace-brand-mark{display:grid;place-items:center;width:26px;height:26px;flex:0 0 26px;border-radius:7px;background:linear-gradient(160deg,rgb(var(--accent-rgb) / .75),var(--accent));box-shadow:0 2px 6px rgb(var(--accent-rgb) / .3),inset 0 .5px 0 rgba(255,255,255,.35);color:#fff;font-size:10px;font-weight:700;letter-spacing:.02em}
.workspace-section-label{display:none}
.workspace-drive{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 8px 22px;color:var(--muted);font-size:12px}
.workspace-drive-control{position:relative;display:inline-flex;width:72px;min-width:0;height:28px;border-radius:8px;background:var(--panel-2);transition:background-color .15s var(--ease),box-shadow .15s var(--ease)}
.workspace-drive-control:hover{background:var(--fill)}
.workspace-drive-control:has(select:focus-visible){background:#fff;box-shadow:0 0 0 1px var(--accent),0 0 0 4px var(--accent-ring)}
.workspace-drive-pill{display:flex;align-items:center;justify-content:space-between;width:100%;height:100%;padding:0 9px 0 10px;color:var(--label);font-size:12px;font-weight:500;pointer-events:none}
.workspace-drive-pill svg{color:var(--tertiary);flex-shrink:0}
.workspace-drive select{position:absolute;inset:0;width:100%;height:100%;margin:0;padding:0;border:0;opacity:0;cursor:pointer}
.workspace-nav-links,.workspace-subnav{display:flex;flex-direction:column;gap:clamp(10px,1.7vh,16px);min-width:0}
.workspace-nav-links button,.workspace-subnav button,.workspace-tools summary{position:relative;display:flex;align-items:center;gap:10px;flex:0 0 auto;min-height:42px;padding:9px 11px;border:0;border-radius:10px;background:transparent;color:var(--label);font:inherit;font-size:13px;letter-spacing:-.005em;text-align:left;cursor:pointer;transition:background-color .15s var(--ease),box-shadow .15s var(--ease)}
.workspace-nav-links button .el-icon,.workspace-subnav button .el-icon,.workspace-tools summary .el-icon{color:var(--accent);font-size:17px!important}
.workspace-nav-links button:hover:not(:disabled):not(.active),.workspace-subnav button:hover:not(:disabled):not(.active),.workspace-tools summary:hover{background:rgba(0,0,0,.04)}
.workspace-nav-links button.active,.workspace-subnav button.active{background:var(--accent-soft);color:var(--accent);font-weight:600}
.workspace-nav-links button:disabled,.workspace-subnav button:disabled,.workspace-brand:disabled{cursor:default;opacity:.45}
.workspace-nav button:focus-visible,.workspace-tools summary:focus-visible{outline:2px solid var(--accent-ring);outline-offset:1px}
.workspace-more,.workspace-tools{margin-top:clamp(10px,1.7vh,16px)}
.workspace-tools summary{list-style:none}
.workspace-tools summary::-webkit-details-marker{display:none}
.workspace-tools summary::after{content:'';width:6px;height:6px;margin:0 3px 2px auto;border-right:1.5px solid var(--tertiary);border-bottom:1.5px solid var(--tertiary);transform:rotate(-45deg);transition:transform .2s var(--ease)}
.workspace-tools[open] summary::after{transform:rotate(45deg)}
.workspace-tools[open]>.workspace-subnav,.workspace-tools[open] .workspace-nav-links{gap:6px;margin-left:12px;margin-top:6px;padding-left:0}
.workspace-tools[open] button{min-height:36px;padding:7px 10px;border-radius:8px}
.workspace-mascot{flex:1 0 140px;display:flex;align-items:center;justify-content:center;padding:24px 0 18px}
.workspace-mascot :deep(.mascot-dock){zoom:1.08}
.workspace-mascot :deep(.mascot-dock:focus-visible){outline:2px solid var(--accent-ring);outline-offset:3px}
.workspace-nav-tail{margin-top:0;padding-top:12px;border-top:1px solid var(--line)}
@media(max-height:760px){.workspace-nav{padding:18px 10px 12px}.workspace-brand{padding-bottom:18px}.workspace-drive{margin-bottom:14px}.workspace-nav-links,.workspace-subnav{gap:6px}.workspace-nav-links button,.workspace-subnav button,.workspace-tools summary{min-height:36px;padding:7px 10px}.workspace-more,.workspace-tools{margin-top:6px}.workspace-mascot{flex-basis:104px;padding:12px 0}.workspace-mascot :deep(.mascot-dock){zoom:.85}}
@media(max-width:1050px){.workspace-nav{inset:12px auto 12px 10px;width:56px;padding:18px 6px 12px}.workspace-label,.workspace-brand strong{display:none}.workspace-brand{padding:0 0 18px;justify-content:center}.workspace-nav-links button,.workspace-subnav button,.workspace-tools summary{justify-content:center;padding-inline:0}.workspace-tools summary::after{display:none}.workspace-tools[open]>.workspace-subnav,.workspace-tools[open] .workspace-nav-links{margin-left:0}.workspace-drive{margin:0 0 14px;justify-content:center}.workspace-drive-control{width:44px}.workspace-drive-pill{justify-content:center;padding:0}.workspace-drive-pill svg{display:none}.workspace-mascot{flex-basis:80px}.workspace-mascot :deep(.mascot-dock){zoom:.29}}
</style>