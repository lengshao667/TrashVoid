<script setup>
import { computed } from 'vue'

const props = defineProps({
  active: { type: String, default: 'clean' },
  cleanSection: { type: String, default: 'daily' },
  cleanWorkspace: Boolean,
  drives: { type: Array, default: () => [] },
  drive: { type: String, default: 'C:' },
  driveEnabled: Boolean,
  disabled: Boolean
})
const emit = defineEmits(['navigate', 'clean-section', 'update:drive'])
const mainItems = [
  { key: 'search', label: '搜索', icon: 'Search' },
  { key: 'recycle', label: '回收站', icon: 'Delete' },
  { key: 'settings', label: '设置', icon: 'Setting' },
  { key: 'more', label: '更多', icon: 'MoreFilled' }
]
const cleanItems = [
  { key: 'daily', label: '日常清理', icon: 'Brush' },
  { key: 'space', label: '空间', icon: 'PieChart' },
  { key: 'monitor', label: '磁盘监管', icon: 'TrendCharts' },
  { key: 'apps', label: '应用', icon: 'Grid' },
  { key: 'leftovers', label: '卸载残留', icon: 'FolderDelete' },
  { key: 'duplicates', label: '重复文件', icon: 'CopyDocument' },
  { key: 'large', label: '大文件', icon: 'Document' }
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
        <button v-for="item in cleanItems" :key="item.key" type="button" :aria-label="item.label" :title="item.label"
          :data-guide="['space', 'monitor', 'apps', 'leftovers', 'duplicates', 'large'].includes(item.key) ? item.key : undefined"
          :class="{ active: active === 'clean' && cleanSection === item.key }" :aria-current="active === 'clean' && cleanSection === item.key ? 'page' : undefined"
          :disabled="disabled" @click="emit('clean-section', item.key)">
          <el-icon :size="16"><component :is="item.icon" /></el-icon><span class="workspace-label">{{ item.label }}</span>
        </button>
      </nav>
      <nav class="workspace-nav-links" aria-label="主功能">
        <button v-for="item in mainItems" :key="item.key" type="button" :data-guide="item.key" :aria-label="item.label" :title="item.label"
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
.workspace-nav-links{flex:1;min-height:180px;margin-top:4px}.workspace-nav-links button:first-child{margin-bottom:auto}.workspace-nav-links button:nth-child(2){border-top:1px solid var(--line);padding-top:12px;border-radius:0}
.workspace-nav-links button,.workspace-subnav button{position:relative;display:flex;align-items:center;gap:10px;flex:0 0 auto;min-height:40px;padding:8px 10px;border:0;border-radius:5px;background:transparent;color:var(--muted);font:inherit;font-size:12px;text-align:left;cursor:pointer}
.workspace-nav-links button:hover:not(:disabled),.workspace-subnav button:hover:not(:disabled){color:var(--text);background:#f0f2f6}
.workspace-nav-links button.active,.workspace-subnav button.active{background:var(--accent-soft);color:var(--text);font-weight:600}
.workspace-nav-links button:disabled,.workspace-subnav button:disabled,.workspace-brand:disabled{cursor:default;opacity:.55}
.workspace-nav button:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.workspace-drive{display:flex;align-items:center;justify-content:space-between;gap:7px;margin:0 10px 16px;color:var(--muted);font-size:11px}
.workspace-drive select{width:64px;min-width:0;height:29px;padding:0 6px;border:1px solid var(--line);border-radius:4px;background:#fff;color:var(--text);font:inherit}
@media(max-width:1050px){.workspace-nav{padding:18px 6px 10px}.workspace-label,.workspace-brand strong,.workspace-section-label{display:none}.workspace-brand{padding:0 0 18px;justify-content:center}.workspace-nav-links button,.workspace-subnav button{justify-content:center;padding-inline:0}.workspace-drive{margin:9px -2px 0}.workspace-drive select{width:48px;padding:0 1px}.workspace-nav::after{width:25px;left:calc(var(--sidebar-width) - 12px)}}
</style>
