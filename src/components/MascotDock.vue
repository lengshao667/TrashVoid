<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { mascotCleaning } from '../utils/mascot-activity.mjs'
import HomeMascot from './HomeMascot.vue'

// Three standing loops, cycled by clicking: resting, inspecting with a lens, and
// swallowing debris. The choice is remembered so the sidebar keeps whatever the
// user last picked instead of resetting on every launch.
const MODES = [
  { key: 'idle', state: 'idle', label: '待机' },
  { key: 'inspect', state: 'scanning', label: '放大查看' },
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
  mealTimer = setInterval(() => {
    // HomeMascot animates one meal per swallowCount increase; keep incrementing
    // monotonically so every cleaning wave spawns flying debris without skipping.
    meals.value += 3
  }, 1350)
}
function stopMeals() {
  if (mealTimer) clearInterval(mealTimer)
  mealTimer = null
  meals.value = 0
}
function sync() {
  if (state.value === 'cleaning') startMeals()
  else stopMeals()
}
function cycle() {
  index.value = (index.value + 1) % MODES.length
  try { localStorage.setItem(STORAGE_KEY, mode.value.key) } catch {}
  sync()
}

watch(state, (next, prev) => {
  if (next === prev) return
  sync()
})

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
      <svg v-if="state === 'scanning'" class="mascot-lens" viewBox="0 0 40 40" aria-hidden="true">
        <path d="M12 10 L13.5 5 L15 10 L20 11.5 L15 13 L13.5 18 L12 13 L7 11.5 Z" fill="#002fa7" opacity=".75" />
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
.mascot-dock-stage { position: relative; display: grid; place-items: center; width: 132px; height: 108px; overflow: visible; }
.mascot-dock-stage :deep(.mascot) { transform: none; transform-origin: 50% 60%; }
.mascot-lens {
  position: absolute;
  left: 2px;
  top: 0;
  width: 38px;
  height: 38px;
  color: #cfe6f5;
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, .35));
  animation: mascot-lens-sweep 2.4s ease-in-out infinite;
}
@keyframes mascot-lens-sweep {
  0%, 100% { transform: translate(0, 0) rotate(-14deg) scale(.92); }
  35% { transform: translate(44px, 8px) rotate(16deg) scale(1.12); }
  70% { transform: translate(18px, 26px) rotate(-10deg) scale(1.02); }
}
@media (prefers-reduced-motion: reduce) {
  .mascot-lens { animation: none; }
}
</style>
