<script setup>
import { nextTick, ref, useId } from 'vue'
const props = defineProps({ context: { type: String, default: '' } })
const visible = ref(false), trigger = ref(null), panel = ref(null)
const panelId = 'file-actions-' + useId()
const popperOptions = { modifiers: [{ name: 'flip', options: { fallbackPlacements: ['bottom-end', 'top-start'] } }] }
function buttons() { return [...(panel.value?.querySelectorAll('button') || [])].filter(button => !button.disabled && button.getAttribute('aria-disabled') !== 'true') }
async function focusFirst() { await nextTick(); buttons()[0]?.focus() }
function keydown(event) {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); visible.value = false; trigger.value?.focus(); return }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  const items = buttons(); if (!items.length) return
  event.preventDefault()
  const index = items.indexOf(document.activeElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
  items[next]?.focus()
}
function actionClicked(event) {
  const button = event.target.closest?.('button')
  if (button && panel.value?.contains(button) && !button.disabled && button.getAttribute('aria-disabled') !== 'true') visible.value = false
}
</script>

<template>
  <span class="file-action-menu">
    <el-popover v-model:visible="visible" placement="bottom-start" trigger="click" :width="176" :show-arrow="false" :offset="6" :persistent="true" :popper-style="visible ? {} : { display: 'none' }" :popper-options="popperOptions" popper-class="file-action-popover">
      <template #reference>
        <span class="file-action-anchor">
        <button ref="trigger" type="button" class="file-action-trigger" :aria-expanded="visible" :aria-controls="panelId" :title="context ? context + '的操作' : '文件操作'" @keydown.down.prevent="visible = true; focusFirst()" @keydown.esc.stop.prevent="visible = false">
          <span>选项</span><svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" :class="{ open: visible }"><path d="m3 4.5 3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg>
        </button>
        </span>
      </template>
      <!-- Read disabled state before an action switches itself to loading. -->
      <div :id="panelId" ref="panel" class="file-action-items" role="group" :aria-label="context ? context + '的操作' : '文件操作'" @click.capture="actionClicked" @keydown="keydown"><slot /></div>
    </el-popover>
  </span>
</template>

<style scoped>
.file-action-anchor{display:inline-flex}
.file-action-menu{display:inline-flex;vertical-align:middle;max-width:100%}.file-action-trigger{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:26px;min-width:64px;padding:0 9px;border:1px solid #d5def0;border-radius:5px;background:#f5f7fc;color:var(--accent,#002fa7);font:inherit;font-size:12px;line-height:1;cursor:pointer;white-space:nowrap}.file-action-trigger:hover,.file-action-trigger[aria-expanded=true]{border-color:var(--accent,#002fa7);background:var(--accent-soft,#edf1fa)}.file-action-trigger:focus-visible{outline:2px solid var(--accent,#002fa7);outline-offset:2px}.file-action-trigger svg{transition:transform .12s ease}.file-action-trigger svg.open{transform:rotate(180deg)}.file-action-items{display:flex;flex-direction:column;gap:2px;max-height:min(280px,60vh);overflow-y:auto;padding:4px}
.file-action-items :deep(button){display:flex;align-items:center;justify-content:flex-start;width:100%;min-height:32px;height:auto;margin:0!important;padding:7px 10px!important;border:0!important;border-radius:4px;background:transparent!important;color:var(--text,#273449);font:inherit;font-size:13px;line-height:1.45;text-align:left;white-space:normal;box-shadow:none!important;cursor:pointer}.file-action-items :deep(button:hover:not(:disabled)){background:var(--accent-soft,#edf1fa)!important;color:var(--accent,#002fa7)}.file-action-items :deep(button:focus-visible){outline:2px solid var(--accent,#002fa7);outline-offset:-2px}.file-action-items :deep(button:disabled),.file-action-items :deep(button[aria-disabled=true]){color:var(--muted,#5e6c7f);opacity:.48;cursor:not-allowed}.file-action-items :deep(.el-button--danger),.file-action-items :deep(.advice-action--danger){color:var(--red,#b64557)}.file-action-items :deep(.el-button>span){display:block;white-space:normal}.file-action-items :deep(.data-action-note),.file-action-items :deep(.advice-blocked){display:block;padding:7px 10px;font-size:12px;line-height:1.6;color:var(--muted,#5e6c7f)}
:global(.file-action-popover.el-popover.el-popper){padding:0;border:1px solid var(--line,#e6e8ee);border-radius:6px;background:#fff;box-shadow:0 5px 18px rgba(39,52,73,.12)}
@media(prefers-reduced-motion:reduce){.file-action-trigger svg{transition:none}}
</style>
