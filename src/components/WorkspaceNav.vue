<script setup>
import { computed } from 'vue'
import { Search, View, Delete, Setting, MoreFilled, Brush, PieChart, TrendCharts, Grid, FolderDelete } from '@element-plus/icons-vue'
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
  { key: 'monitor', label: '磁盘监管', icon: TrendCharts },
  { key: 'apps', label: '应用', icon: Grid },
  { key: 'leftovers', label: '卸载残留', icon: FolderDelete }
]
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
        <select :value="drive" :disabled="disabled" aria-label="当前磁盘"
          @change="emit('update:drive', $event.target.value)">
          <option v-for="item in drives" :key="item.letter" :value="item.letter">{{ item.letter }}</option>
        </select>
      </label>
      <span class="workspace-section-label">整理</span>
      <nav class="workspace-subnav" aria-label="清理功能">
        <button v-for="item in cleanItems.slice(0, 4)" :key="item.key" type="button" :aria-label="item.label" :title="item.label"
          :data-guide="['space', 'monitor', 'apps', 'leftovers'].includes(item.key) ? item.key : undefined"
          :class="{ active: active === 'clean' && cleanSection === item.key }" :aria-current="active === 'clean' && cleanSection === item.key ? 'page' : undefined"
          :disabled="disabled" @click="emit('clean-section', item.key)">
          <el-icon :size="16"><component :is="item.icon" /></el-icon><span class="workspace-label">{{ item.label }}</span>
        </button>
      </nav>
      <details class="workspace-tools" :open="toolsExpanded || ['search', 'identify', 'recycle', 'more'].includes(active) || cleanSection === 'leftovers'">
      <summary><el-icon :size="16"><MoreFilled /></el-icon><span class="workspace-label">工具</span></summary>
      <nav class="workspace-nav-links" aria-label="工具功能">
        <button v-for="item in mainItems.filter(item => item.key !== 'settings')" :key="item.key" type="button" :data-guide="item.guide || item.key" :aria-label="item.label" :title="item.label"
          :class="{ active: active === item.key }" :aria-current="active === item.key ? 'page' : undefined"
          :disabled="disabled" @click="emit('navigate', item.key)">
          <el-icon :size="16"><component :is="item.icon" /></el-icon><span class="workspace-label">{{ item.label }}</span>
        </button>
      </nav>
      <nav class="workspace-subnav" aria-label="卸载残留入口"><button v-for="item in cleanItems.slice(4)" :key="item.key" type="button" :aria-label="item.label" :title="item.label" :data-guide="item.key" :class="{ active: active === 'clean' && cleanSection === item.key }" :aria-current="active === 'clean' && cleanSection === item.key ? 'page' : undefined" :disabled="disabled" @click="emit('clean-section', item.key)"><el-icon :size="16"><component :is="item.icon" /></el-icon><span class="workspace-label">{{ item.label }}</span></button></nav>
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
.workspace-nav{position:fixed;inset:0 auto 0 0;width:var(--sidebar-width);z-index:20;display:flex;flex-direction:column;padding:24px 12px 14px;background:var(--sidebar-bg);color:var(--text);overflow-y:auto}
.workspace-nav::after{content:'';position:fixed;top:0;bottom:0;left:calc(var(--sidebar-width) - 16px);width:34px;background:linear-gradient(90deg,var(--sidebar-bg),rgba(245,246,248,.65)38%,rgba(255,255,255,0));filter:blur(4px);pointer-events:none;z-index:-1}
.workspace-brand{display:flex;align-items:center;gap:8px;flex:0 0 auto;padding:0 8px 22px;border:0;background:none;color:var(--text);font:inherit;cursor:pointer;text-align:left}
.workspace-brand strong{font-size:16px;font-weight:650}
.workspace-brand-mark{display:grid;place-items:center;width:25px;height:25px;flex:0 0 25px;border-radius:5px;background:var(--accent);color:#fff;font-size:10px;font-weight:600}
.workspace-section-label{padding:7px 10px;color:var(--muted);font-size:11px}
.workspace-nav-links,.workspace-subnav{display:flex;flex-direction:column;gap:3px;min-width:0}
.workspace-nav-links{flex:1 1 auto;min-height:0;margin-top:4px;justify-content:flex-start}.workspace-nav-tail{margin-top:0}.workspace-nav-tail button:first-child{border-top:1px solid var(--line);padding-top:12px;border-radius:0}
.workspace-nav-links button,.workspace-subnav button{position:relative;display:flex;align-items:center;gap:10px;flex:0 0 auto;min-height:40px;padding:8px 10px;border:0;border-radius:5px;background:transparent;color:var(--muted);font:inherit;font-size:12px;text-align:left;cursor:pointer}
.workspace-nav-links button:hover:not(:disabled),.workspace-subnav button:hover:not(:disabled){color:var(--text);background:#f0f2f6}
.workspace-nav-links button.active,.workspace-subnav button.active{background:var(--accent-soft);color:var(--text);font-weight:600}
.workspace-nav-links button:disabled,.workspace-subnav button:disabled,.workspace-brand:disabled{cursor:default;opacity:.55}
.workspace-nav button:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.workspace-drive{display:flex;align-items:center;justify-content:space-between;gap:7px;margin:0 10px 16px;color:var(--muted);font-size:11px}
.workspace-drive select{width:64px;min-width:0;height:29px;padding:0 6px;border:1px solid var(--line);border-radius:4px;background:#fff;color:var(--text);font:inherit}
@media(max-width:1050px){.workspace-nav{padding:18px 6px 10px}.workspace-label,.workspace-brand strong,.workspace-section-label{display:none}.workspace-brand{padding:0 0 18px;justify-content:center}.workspace-nav-links button,.workspace-subnav button{justify-content:center;padding-inline:0}.workspace-drive{margin:9px -2px 0}.workspace-drive select{width:48px;padding:0 1px}.workspace-nav::after{width:25px;left:calc(var(--sidebar-width) - 12px)}}
</style>
<style scoped>
.workspace-nav{inset:16px auto 16px 16px;width:calc(var(--sidebar-width) - 32px);padding:24px 10px 14px;border-radius:var(--floating-radius);background:var(--panel);box-shadow:var(--floating-shadow);overflow-y:auto;scrollbar-width:thin}.workspace-nav::after{display:none}.workspace-subnav{gap:clamp(14px,2.3vh,24px)}.workspace-nav-links{flex:0 0 auto;gap:8px}.workspace-nav-tail{margin-top:0}.workspace-nav-tail button:first-child{border:0;border-radius:8px;padding-top:8px}.workspace-brand{padding-bottom:28px}.workspace-section-label{display:none}.workspace-drive{margin-bottom:24px}.workspace-nav button{border-radius:8px}.workspace-tools{margin-top:16px}.workspace-tools summary{display:flex;align-items:center;gap:10px;min-height:42px;padding:10px;list-style:none;color:var(--muted);font-size:12px;cursor:pointer;border-radius:8px}.workspace-tools summary::after{content:'+';margin-left:auto}.workspace-tools[open] summary::after{content:'−'}.workspace-tools summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.workspace-tools summary:hover{background:var(--accent-soft)}.workspace-tools[open] .workspace-nav-links,.workspace-tools[open]>.workspace-subnav{padding-left:6px;border-left:1px solid var(--line);margin-left:10px}.workspace-mascot{flex:1 0 155px;display:flex;align-items:center;justify-content:center;padding:24px 0 18px}.workspace-mascot :deep(.mascot-dock){zoom:1.08}.workspace-mascot :deep(.mascot-dock:focus-visible){outline:2px solid var(--accent);outline-offset:3px}@media(max-width:1050px){.workspace-nav{inset:12px auto 12px 10px;width:52px;padding:18px 4px 10px}.workspace-drive{margin-inline:0}.workspace-drive select{width:44px}.workspace-tools summary{justify-content:center;padding:10px 0}.workspace-tools summary::after{display:none}.workspace-tools[open] .workspace-nav-links,.workspace-tools[open]>.workspace-subnav{padding-left:0;border:0;margin-left:0}.workspace-mascot :deep(.mascot-dock){zoom:.29}}
</style>

<style scoped>
.workspace-subnav>button{min-height:46px}.workspace-tools[open]>.workspace-subnav{gap:8px}@media(max-height:760px){.workspace-subnav{gap:10px}.workspace-mascot{flex-basis:110px;padding:14px 0}.workspace-mascot :deep(.mascot-dock){zoom:.85}}@media(max-width:1050px){.workspace-subnav{gap:14px}.workspace-mascot{flex-basis:80px}.workspace-mascot :deep(.mascot-dock){zoom:.29}}
</style>
