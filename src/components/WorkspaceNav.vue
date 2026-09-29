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
  { key: 'clean', label: '清理' },
  { key: 'search', label: '搜索' },
  { key: 'recycle', label: '回收站' },
  { key: 'settings', label: '设置' },
  { key: 'more', label: '更多' }
]
const cleanItems = [
  { key: 'daily', label: '日常清理' },
  { key: 'space', label: '空间' },
  { key: 'apps', label: '应用' },
  { key: 'duplicates', label: '重复文件' },
  { key: 'large', label: '大文件' }
]
const showDrive = computed(() => props.cleanWorkspace && props.driveEnabled && props.drives.length > 0)
</script>

<template>
  <header class="workspace-nav">
    <div class="workspace-nav-main">
      <button class="workspace-brand" type="button" :disabled="disabled" @click="emit('navigate', 'clean')">
        <span class="workspace-brand-mark" aria-hidden="true">TV</span>
        <strong>TrashVoid</strong>
      </button>
      <nav class="workspace-nav-links" aria-label="主功能">
        <button v-for="item in mainItems" :key="item.key" type="button" :data-guide="['search', 'recycle', 'settings', 'more'].includes(item.key) ? item.key : undefined"
          :class="{ active: active === item.key }" :aria-current="active === item.key ? 'page' : undefined"
          :disabled="disabled" @click="emit('navigate', item.key)">
          {{ item.label }}
        </button>
      </nav>
      <label v-if="showDrive" class="workspace-drive" data-guide="drive">
        <span>磁盘</span>
        <select :value="drive" :disabled="disabled" aria-label="当前磁盘"
          @change="emit('update:drive', $event.target.value)">
          <option v-for="item in drives" :key="item.letter" :value="item.letter">{{ item.letter }}</option>
        </select>
      </label>
    </div>
    <nav v-if="cleanWorkspace" class="workspace-subnav" aria-label="清理功能">
      <button v-for="item in cleanItems" :key="item.key" type="button" :data-guide="['space', 'apps', 'duplicates', 'large'].includes(item.key) ? item.key : undefined"
        :class="{ active: cleanSection === item.key }" :aria-current="cleanSection === item.key ? 'page' : undefined"
        :disabled="disabled" @click="emit('clean-section', item.key)">
        {{ item.label }}
      </button>
    </nav>
  </header>
</template>

<style scoped>
.workspace-nav{position:sticky;top:0;z-index:20;background:#f3f7fc;border-bottom:1px solid #dce5f0;color:#17243a}
.workspace-nav-main{display:flex;align-items:center;gap:24px;max-width:1180px;min-height:58px;margin:0 auto;padding:0 24px}
.workspace-brand{display:inline-flex;align-items:center;gap:9px;flex:0 0 auto;padding:0;border:0;background:none;color:#17243a;font:inherit;cursor:pointer}
.workspace-brand strong{font-size:16px;letter-spacing:-.2px}
.workspace-brand-mark{display:grid;place-items:center;width:30px;height:30px;border-radius:8px;background:#fff;color:#18a77e;font-size:11px;font-weight:800}
.workspace-nav-links{display:flex;align-items:stretch;align-self:stretch;gap:4px;min-width:0}
.workspace-nav-links button,.workspace-subnav button{position:relative;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;padding:0 13px;border:0;background:transparent;color:#5d6d80;font:inherit;font-size:13px;cursor:pointer}
.workspace-nav-links button:hover:not(:disabled),.workspace-subnav button:hover:not(:disabled){color:#17243a}
.workspace-nav-links button.active,.workspace-subnav button.active{color:#087c60;font-weight:700}
.workspace-nav-links button.active::after,.workspace-subnav button.active::after{position:absolute;right:12px;bottom:0;left:12px;height:3px;border-radius:2px 2px 0 0;background:#2ed6a1;content:''}
.workspace-nav-links button:disabled,.workspace-subnav button:disabled,.workspace-brand:disabled{cursor:default;opacity:.55}
.workspace-nav button:focus-visible{outline:2px solid #168d6c;outline-offset:-3px;border-radius:5px}
.workspace-drive{display:flex;align-items:center;gap:7px;margin-left:auto;color:#63758b;font-size:12px}
.workspace-drive select{min-width:66px;height:32px;padding:0 8px;border:1px solid #dce5f0;border-radius:7px;background:#fff;color:#24344c;font:inherit}
.workspace-subnav{display:flex;align-items:stretch;gap:3px;max-width:1180px;min-height:40px;margin:0 auto;padding:0 24px;overflow-x:auto}
.workspace-subnav button{font-size:12px}
.workspace-subnav button.active::after{height:2px}
@media(max-width:760px){.workspace-nav-main{gap:10px;padding:0 12px;overflow-x:auto}.workspace-brand strong{display:none}.workspace-nav-links button{padding:0 9px}.workspace-drive span{display:none}.workspace-subnav{padding:0 12px}}
</style>
