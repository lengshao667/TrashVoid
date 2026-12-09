<script setup>
import { computed } from 'vue'
import HomeMascot from './HomeMascot.vue'
import { formatBytes } from '../utils/space-summary.mjs'

const props = defineProps({
  visible: Boolean,
  bytes: { type: Number, default: 0 },
  count: { type: Number, default: 0 },
  totalFreedBytes: { type: Number, default: 0 },
  deleteMode: { type: String, default: 'recycle' }
})
const emit = defineEmits(['close', 'pause', 'resume'])

const headline = computed(() => props.deleteMode === 'direct' ? '空间已释放' : '清理完成')
const actionNote = computed(() => props.deleteMode === 'direct'
  ? `本次永久释放 ${formatBytes(props.bytes)}（${props.count.toLocaleString()} 项）`
  : `本次已整理 ${formatBytes(props.bytes)}（${props.count.toLocaleString()} 项，已放入回收站）`)
</script>

<template>
  <Transition name="celebrate-card">
    <aside v-if="visible" class="cleanup-celebrate-card" role="status" aria-live="polite" aria-label="清理完成反馈" @mouseenter="emit('pause')" @mouseleave="emit('resume')">
      <button type="button" class="celebrate-close" aria-label="关闭提示" @click="emit('close')">×</button>
      <div class="celebrate-mascot">
        <HomeMascot :size="104" state="success" variant="pearl" />
      </div>
      <div class="celebrate-body">
        <span class="celebrate-kicker">{{ headline }}</span>
        <strong class="celebrate-amount">{{ formatBytes(bytes) }}</strong>
        <p class="celebrate-detail">{{ actionNote }}</p>
        <div v-if="totalFreedBytes > 0" class="celebrate-total">
          <span>累计已为你整理</span>
          <strong>{{ formatBytes(totalFreedBytes) }}</strong>
        </div>
        <button type="button" class="celebrate-done-btn" @click="emit('close')">太棒了</button>
      </div>
    </aside>
  </Transition>
</template>

<style scoped>
.cleanup-celebrate-card button { pointer-events: auto; }
.cleanup-celebrate-card { pointer-events: none;
  position: fixed;
  right: 28px;
  top: 24px;
  z-index: 95;
  width: min(360px, calc(100vw - 32px));
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr);
  gap: 14px;
  align-items: center;
  padding: 18px 20px 18px 14px;
  border-radius: 20px;
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(18px);
  border: 1px solid rgba(0, 47, 167, 0.14);
  box-shadow: 0 18px 42px rgba(15, 23, 42, 0.14), 0 2px 8px rgba(0, 47, 167, 0.08);
}
.celebrate-close {
  position: absolute;
  top: 10px;
  right: 12px;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--muted);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}
.celebrate-close:hover { background: var(--panel-2); color: var(--text); }
.celebrate-mascot { display: flex; align-items: center; justify-content: center; }
.celebrate-body { min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.celebrate-kicker { font-size: 12px; font-weight: 600; color: var(--accent); letter-spacing: 0.01em; }
.celebrate-amount { font-size: 26px; font-weight: 700; line-height: 1.15; letter-spacing: -0.02em; color: var(--text); font-variant-numeric: tabular-nums; }
.celebrate-detail { margin: 2px 0 0; font-size: 12px; line-height: 1.5; color: var(--muted); }
.celebrate-total {
  margin-top: 6px;
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(0, 47, 167, 0.07);
  font-size: 11px;
  color: var(--muted);
  width: fit-content;
}
.celebrate-total strong { color: var(--accent); font-weight: 650; font-variant-numeric: tabular-nums; }
.celebrate-done-btn {
  margin-top: 8px;
  align-self: flex-start;
  padding: 6px 16px;
  border: 0;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.celebrate-done-btn:hover { filter: brightness(1.08); }
.celebrate-card-enter-active { transition: opacity .26s ease, transform .38s cubic-bezier(.22, 1.28, .36, 1); }
.celebrate-card-leave-active { transition: opacity .2s ease, transform .2s ease; }
.celebrate-card-enter-from, .celebrate-card-leave-to { opacity: 0; transform: translateY(-16px) scale(.95); }
</style>
