<script setup>
import { ref } from 'vue'
import { ElSwitch } from 'element-plus'
import { WAITING_GAME_LABEL, WAITING_GAME_HELP } from '../data/waiting-game.mjs'
import { waitingGameEnabled, setWaitingGameEnabled } from '../utils/waiting-game-preference.mjs'
const error = ref('')
function change(value) {
  try { setWaitingGameEnabled(value); error.value = '' }
  catch (failure) { error.value = failure.message }
}
</script>

<template>
  <section class="waiting-game-setting" :aria-label="WAITING_GAME_LABEL">
    <div class="waiting-game-copy">
      <strong>{{ WAITING_GAME_LABEL }}</strong>
      <p>{{ WAITING_GAME_HELP }}</p>
      <p v-if="error" class="waiting-game-error" role="alert">{{ error }}</p>
    </div>
    <ElSwitch :model-value="waitingGameEnabled" :aria-label="WAITING_GAME_LABEL" @change="change" />
  </section>
</template>

<style scoped>
.waiting-game-setting{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:14px 0;border-bottom:1px solid var(--line);margin-bottom:14px}
.waiting-game-copy{min-width:0}.waiting-game-copy strong{font-size:13px;font-weight:650;color:var(--text)}.waiting-game-copy p{margin:5px 0 0;font-size:12px;line-height:1.65;color:var(--muted);overflow-wrap:anywhere}.waiting-game-copy .waiting-game-error{color:var(--el-color-danger,#c54242)}.waiting-game-setting>.el-switch{flex-shrink:0}
</style>
