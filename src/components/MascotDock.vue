<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { mascotCleaning } from '../utils/mascot-activity.mjs'
import HomeMascot from './HomeMascot.vue'

// Three standing loops, cycled by clicking: resting, inspecting with a lens, and
// swallowing debris. The choice is remembered so the sidebar keeps whatever the
// user last picked instead of resetting on every launch.
const MODES = [
  { key: 'idle', state: 'idle', label: '待机' },
  { key: 'inspect', state: 'idle', label: '放大查看' },
  { key: 'sweep', state: 'cleaning', label: '吸取垃圾' }
]
const STORAGE_KEY = 'trashvoid-mascot-mode-v1'
const index = ref(0)
const meals = ref(0)
let mealTimer = null

const mode = computed(() => MODES[index.value])
const state = computed(() => (mascotCleaning.value ? 'cleaning' : mode.value.state))

function startMeals() {
  stopMeals()
  meals.value = 3
  let tick = 0
  mealTimer = setInterval(() => {
    // HomeMascot animates one meal per swallowCount increase; keep feeding it a
    // steady trickle so the sweep loop reads as continuous work.
    tick += 1
    meals.value = 3 + (tick % 4)
  }, 1400)
}
function stopMeals() {
  if (mealTimer) clearInterval(mealTimer)
  mealTimer = null
  meals.value = 0
}
function sync() {
  if (mode.value.key === 'sweep') startMeals()
  else stopMeals()
}
function cycle() {
  index.value = (index.value + 1) % MODES.length
  try { localStorage.setItem(STORAGE_KEY, mode.value.key) } catch {}
  sync()
}

onMounted(() => {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    const found = MODES.findIndex(entry => entry.key === saved)
    if (found >= 0) index.value = found
  } catch {}
  sync()
})
onBeforeUnmount(stopMeals)
</script>

<template>
  <button class="mascot-dock" type="button" :aria-label="`吉祥物：${mode.label}（点一下换动作）`" :title="`点一下换动作 · 当前：${mode.label}`" @click="cycle">
    <span class="mascot-dock-stage" :data-mode="mode.key">
      <HomeMascot :size="112" :state="state" :swallow-count="meals" variant="pearl" />
      <svg v-if="mode.key === 'inspect'" class="mascot-lens" viewBox="0 0 40 40" aria-hidden="true">
        <circle cx="17" cy="17" r="9" fill="rgba(120,200,255,.18)" stroke="currentColor" stroke-width="2.2" />
        <line x1="24" y1="24" x2="33" y2="33" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" />
      </svg>
    </span>
  </button>
</template>

<style scoped>
.mascot-dock {
  display: block;
  margin: 10px auto 4px;
  padding: 4px 6px 2px;
  border: 0;
  background: none;
  border-radius: 12px;
  cursor: pointer;
  color: #8fb4cc;
}
.mascot-dock:hover { opacity: .92; }
.mascot-dock:focus-visible { outline: none; }
.mascot-dock-stage { position: relative; display: block; width: 124px; height: 92px; }
.mascot-dock-stage :deep(.mascot) { transform: none; transform-origin: 50% 60%; }
.mascot-dock-stage :deep(img) { mix-blend-mode: multiply; }
.mascot-lens {
  position: absolute;
  left: 4px;
  top: 2px;
  width: 34px;
  height: 34px;
  color: #cfe6f5;
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, .35));
  animation: mascot-lens-sweep 3.6s ease-in-out infinite;
}
@keyframes mascot-lens-sweep {
  0%, 100% { transform: translate(0, 0) rotate(-8deg); }
  35% { transform: translate(30px, 6px) rotate(6deg); }
  70% { transform: translate(14px, 16px) rotate(-3deg); }
}
@media (prefers-reduced-motion: reduce) {
  .mascot-lens { animation: none; }
}
</style>
