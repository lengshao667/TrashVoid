<script setup>
import { computed } from 'vue'
import WaitingGame from './WaitingGame.vue'
const props = defineProps({ visible: Boolean, value: { type: Object, default: null }, stopping: Boolean })
defineEmits(['stop', 'retry', 'exit'])
const waiting = computed(() => !props.value || props.value.state === 'scanning')
const permission = computed(() => props.value?.state === 'partial' && props.value.permissions && !props.value.permissionDecision)
const title = computed(() => permission.value ? '请确认未读取的位置' : waiting.value ? (props.value?.updating ? '正在更新完整扫描' : '正在完整扫描') : '扫描未完成')
const count = value => Number(value || 0).toLocaleString()
</script>
<template>
  <el-dialog :model-value="visible" :title="title" width="min(500px, calc(100vw - 32px))"
    class="unified-scan-dialog" append-to-body align-center :show-close="false" :close-on-click-modal="false"
    :close-on-press-escape="false" :lock-scroll="true" :before-close="() => {}">
    <p class="scan-intro">{{ permission ? '可读取的位置已检查完，请选择补扫或跳过没有权限的位置。' : waiting ? '扫描结束后就能使用各项功能。只读取文件信息，不会删除内容。' : value?.message || '本次扫描没有完成，请重新扫描后再使用。' }}</p>
    <div v-if="waiting" class="scan-track" role="progressbar" aria-label="完整扫描进度" :aria-valuetext="value?.phase || '正在准备完整扫描'" />
    <div class="scan-counts" aria-live="off">
      <div><strong>{{ count(value?.files) }}</strong><span>已检查文件</span></div>
      <div><strong>{{ count(value?.directories) }}</strong><span>已检查文件夹</span></div>
    </div>
    <p class="scan-phase" role="status">{{ stopping ? '正在停止扫描，请稍等…' : permission ? '等待权限选择' : value?.phase || (waiting ? '正在读取磁盘信息…' : '原有扫描记录保持不变。') }}</p>
    <p v-if="waiting" class="scan-note">首次扫描和文件较多时需要更久，扫描前无法准确知道文件总数。</p>
    <WaitingGame :enabled="visible && waiting && !stopping" compact />
    <template #footer>
      <el-button @click="$emit('exit')">退出 TV</el-button>
      <el-button v-if="waiting" :disabled="stopping || !value?.cancellable" @click="$emit('stop')">{{ stopping ? '正在停止…' : '停止扫描' }}</el-button>
      <el-button v-else-if="!permission" type="primary" @click="$emit('retry')">重新完整扫描</el-button>
    </template>
  </el-dialog>
</template>
<style scoped>
:global(.unified-scan-dialog){display:flex;flex-direction:column;max-height:calc(100dvh - 32px)}
:global(.unified-scan-dialog .el-dialog__header),:global(.unified-scan-dialog .el-dialog__footer){flex-shrink:0}
:global(.unified-scan-dialog .el-dialog__body){min-height:0;overflow-y:auto}
:global(.unified-scan-dialog:has(.loading-runner) .scan-intro){margin-bottom:12px}
:global(.unified-scan-dialog:has(.loading-runner) .scan-counts){margin:12px 0 10px}
:global(.unified-scan-dialog:has(.loading-runner) .scan-phase){margin:6px 0}
:global(.unified-scan-dialog:has(.loading-runner) .scan-note){margin:6px 0 0}
.scan-intro{margin:0 0 24px;color:var(--text);font-size:14px;line-height:1.8;overflow-wrap:anywhere}.scan-track{height:5px;background:var(--line);border-radius:3px;overflow:hidden}.scan-track:after{content:'';display:block;width:32%;height:100%;background:#0033b2;animation:scan-sweep 1.4s ease-in-out infinite}.scan-counts{display:flex;gap:36px;margin:25px 0 20px}.scan-counts>div{display:grid;gap:6px;min-width:0}.scan-counts strong{font-size:26px;font-weight:650;color:var(--text);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.scan-counts span,.scan-note{font-size:12px;color:var(--muted)}.scan-phase{font-size:13px;color:var(--text);line-height:1.7;overflow-wrap:anywhere}.scan-note{line-height:1.7;margin-bottom:0}@keyframes scan-sweep{from{transform:translateX(-100%)}to{transform:translateX(415%)}}@media(prefers-reduced-motion:reduce){.scan-track:after{animation:none}}@media(max-width:420px){.scan-counts{gap:20px}.scan-counts strong{font-size:23px}}
</style>
