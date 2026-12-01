<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Mascot2DVector from './Mascot2DVector.vue'
import MascotDebrisIcon from './MascotDebrisIcon.vue'

const props = defineProps({
  size: { type: Number, default: 220 },
  state: { type: String, default: 'idle' },
  swallowCount: { type: Number, default: 0 },
  variant: { type: String, default: 'pearl' }
})

const labels = {
  idle: '等待开始',
  scanning: '正在扫描文件',
  ready: '扫描完成，等待清理',
  cleaning: '正在清理垃圾',
  success: '清理完成',
  protected: '文件已保留'
}
const label = computed(() => labels[props.state] || labels.idle)
const vectorMode = computed(() => {
  if (props.state === 'scanning') return 'scanning'
  if (props.state === 'cleaning') return 'cleaning'
  if (props.state === 'success') return 'success'
  if (props.state === 'ready') return 'ready'
  return 'idle'
})

const blinkClosed = ref(false)
const meal = ref(null)
const pending = ref(0)
const reduced = ref(false)
let timer, blinkTimer, blinkOpenTimer, media, batchId = 0, mounted = false
const MEAL_MS = 1250

// A fixed CSS-only pool, independent of file counts and the actual cleanup queue.
const scanDebris = [
  { id: 'left-paper', type: 0, lane: 6, duration: 3.8, delay: -.4, drift: .018, spin: 150 },
  { id: 'left-crumple', type: 3, lane: 15, duration: 4.2, delay: -2.3, drift: -.022, spin: -180 },
  { id: 'right-cup', type: 4, lane: 84, duration: 3.5, delay: -1.1, drift: .014, spin: 115 },
  { id: 'right-sheets', type: 5, lane: 93, duration: 4.5, delay: -3.2, drift: -.015, spin: -145 },
  { id: 'left-cup', type: 4, lane: 10, duration: 4.4, delay: -3.6, drift: -.018, spin: -125 },
  { id: 'right-crumple', type: 3, lane: 89, duration: 3.9, delay: -2.4, drift: .016, spin: 200 },
  { id: 'left-sheets', type: 5, lane: 19, duration: 3.6, delay: -1.7, drift: -.016, spin: 130 },
  { id: 'right-paper', type: 0, lane: 80, duration: 4.1, delay: -.6, drift: .018, spin: -165 }
]

function scanPieceStyle(piece) {
  return {
    '--lane': `${piece.lane}%`,
    '--fall-time': `${piece.duration}s`,
    '--fall-delay': `${piece.delay}s`,
    '--fall-drift': `${piece.drift * props.size}px`,
    '--fall-spin': `${piece.spin}deg`
  }
}

function clearMeals() {
  clearTimeout(timer); timer = null; meal.value = null; pending.value = 0
}

function startMeal() {
  if (reduced.value || meal.value || pending.value <= 0 || !['cleaning', 'success'].includes(props.state)) return
  const count = Math.min(3, pending.value), id = ++batchId
  pending.value -= count
  meal.value = {
    id,
    pieces: Array.from({ length: count }, (_, index) => ({
      id: `${id}-${index}`,
      type: (id + index) % 6,
      side: (id + index) % 2 ? -1 : 1,
      bend: [0.08, -0.12, 0.02][index],
      delay: index * 65
    }))
  }
  timer = setTimeout(() => {
    meal.value = null
    timer = setTimeout(startMeal, 100)
  }, MEAL_MS)
}

function pieceStyle(piece) {
  const size = props.size
  return {
    '--sx': `${piece.side * size * 0.44}px`,
    '--sy': `${piece.bend * size}px`,
    '--jx': `${piece.side * size * 0.42}px`,
    '--jy': `${(piece.bend + 0.025) * size}px`,
    '--mx': `${piece.side * size * 0.30}px`,
    '--my': `${(piece.bend - piece.side * 0.09) * size}px`,
    '--nx': `${piece.side * size * 0.12}px`,
    '--ny': `${-piece.bend * size * 0.45}px`,
    '--angle': `${piece.side * -18}deg`,
    '--delay': `${piece.delay}ms`
  }
}

function clearBlink() {
  clearTimeout(blinkTimer); clearTimeout(blinkOpenTimer)
  blinkTimer = null; blinkOpenTimer = null; blinkClosed.value = false
}

function scheduleBlink() {
  clearTimeout(blinkTimer); clearTimeout(blinkOpenTimer)
  blinkTimer = null; blinkOpenTimer = null
  if (!mounted || reduced.value) { blinkClosed.value = false; return }
  blinkTimer = setTimeout(() => {
    blinkClosed.value = true
    blinkOpenTimer = setTimeout(() => { blinkClosed.value = false; scheduleBlink() }, 160)
  }, 2600 + Math.random() * 1800)
}

watch([() => props.state, () => props.swallowCount], ([state, count], old = []) => {
  const [previousState, previousCount = 0] = old
  if (!['cleaning', 'success'].includes(state)) { clearMeals(); return }
  const enteredCleaning = state === 'cleaning' && previousState !== 'cleaning'
  if (enteredCleaning) clearMeals()
  const delta = enteredCleaning ? Math.max(0, Number(count) || 0) : Math.max(0, Number(count) - Number(previousCount))
  if (!reduced.value && delta > 0) {
    pending.value = Math.min(6, pending.value + Math.min(3, delta))
    startMeal()
  }
}, { immediate: true })

watch(() => reduced.value, scheduleBlink)

function motionPreference(event) {
  reduced.value = event.matches
  if (event.matches) clearMeals()
  scheduleBlink()
}

onMounted(() => {
  mounted = true
  media = window.matchMedia('(prefers-reduced-motion: reduce)')
  motionPreference(media)
  media.addEventListener('change', motionPreference)
})

onBeforeUnmount(() => {
  mounted = false
  clearMeals()
  clearBlink()
  media?.removeEventListener('change', motionPreference)
})
</script>

<template>
  <div
    class="trashvoid-mascot home-mascot"
    :class="[`is-${state}`, { 'is-feeding': !!meal }]"
    :style="{
      width: size + 'px',
      height: size + 'px',
      '--piece-size': size * 0.145 + 'px',
      '--scan-piece-size': size * 0.105 + 'px',
      '--fall-distance': size * 0.96 + 'px'
    }"
    role="img"
    :aria-label="label"
  >
    <div class="mascot-ground" aria-hidden="true"></div>
    <div class="character-float">
      <div class="character-pose">
        <div v-if="state === 'scanning' && !reduced" class="scan-debris" aria-hidden="true">
          <div v-for="piece in scanDebris" :key="piece.id" class="scan-debris-flight" :style="scanPieceStyle(piece)">
            <MascotDebrisIcon class="scan-trash-icon" :type="piece.type" />
          </div>
        </div>

        <div class="mascot-vector-wrap">
          <Mascot2DVector
            :size="size"
            :mode="vectorMode"
            :blinking="blinkClosed"
            :feeding="!!meal"
            :reduced="reduced"
          />
        </div>

        <svg v-if="!reduced && (state === 'cleaning' || meal)" class="suction-lines" viewBox="0 0 100 100" aria-hidden="true">
          <path d="M8 42 Q26 50 44 62" />
          <path d="M10 72 Q28 68 44 65" />
          <path d="M92 42 Q74 50 56 62" />
          <path d="M90 72 Q72 68 56 65" />
        </svg>

        <div v-if="meal" :key="meal.id" class="meal" aria-hidden="true">
          <div v-for="piece in meal.pieces" :key="piece.id" class="debris-flight" :style="pieceStyle(piece)">
            <MascotDebrisIcon class="debris-icon" :type="piece.type" />
          </div>
          <div class="portal-ripple"></div>
        </div>
      </div>
    </div>

    <div v-if="state === 'success' && !meal && pending === 0" class="completion-mark" aria-hidden="true">
      <svg viewBox="0 0 32 32">
        <circle cx="16" cy="16" r="14" fill="#10b981" />
        <path d="m9 16 5 5 9-10" stroke="#fff" stroke-width="3.2" fill="none" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </div>
  </div>
</template>

<style scoped>
.home-mascot{position:relative;display:inline-block;isolation:isolate;overflow:visible;pointer-events:none;user-select:none}
.mascot-ground{position:absolute;left:26%;right:26%;bottom:6%;height:7%;background:#60a5fa;border-radius:50%;filter:blur(6px);opacity:.26;animation:ground-breathe 3.2s ease-in-out infinite}
.character-float,.character-pose{position:absolute;inset:0;transform-origin:50% 56%}
.character-float{animation:idle-float 5.2s ease-in-out infinite;will-change:transform}
.character-pose{animation:idle-breathe 3.2s ease-in-out infinite;will-change:transform}
.mascot-vector-wrap{position:absolute;inset:0;display:grid;place-items:center;z-index:2}
.is-scanning .character-float{animation:scan-look 2.4s ease-in-out infinite}
.is-scanning .character-pose{animation:scan-bob 1.2s ease-in-out infinite}
.is-ready .character-pose{animation:ready-hop .7s cubic-bezier(.2,.65,.25,1) both}
.is-cleaning .character-pose{animation:charge-wait 1.1s ease-in-out infinite}
.is-success .character-pose{animation:happy-bounce .92s ease-in-out infinite}
.is-feeding .character-pose{animation:gulp-pose 1.25s linear both}
.suction-lines{position:absolute;inset:0;width:100%;height:100%;z-index:4;fill:none;stroke:#2563eb;stroke-width:1.4;stroke-linecap:round;stroke-dasharray:4 7;opacity:.48;animation:air-flow .58s linear infinite}
.is-feeding .suction-lines{opacity:.85}
.meal{position:absolute;inset:0;z-index:5;overflow:visible}
.debris-flight{position:absolute;left:50%;top:64%;width:0;height:0;transform-origin:0 0;animation:debris-in 1.08s cubic-bezier(.42,0,.88,.56) var(--delay) both}
.debris-icon{position:absolute;left:calc(var(--piece-size) / -2);top:calc(var(--piece-size) / -2);width:var(--piece-size);height:var(--piece-size);filter:drop-shadow(0 2px 3px rgba(37,99,235,.25))}
.scan-debris{position:absolute;inset:0;z-index:5;overflow:hidden;pointer-events:none}
.scan-debris-flight{position:absolute;left:calc(var(--lane) - var(--scan-piece-size) / 2);top:0;width:var(--scan-piece-size);height:var(--scan-piece-size);opacity:0;will-change:transform,opacity;animation:scan-trash-fall var(--fall-time) linear var(--fall-delay) infinite}
.scan-trash-icon{display:block;width:100%;height:100%;filter:drop-shadow(0 1px 2px rgba(37,99,235,.18))}
.portal-ripple{position:absolute;left:50%;top:64%;width:22%;height:20%;border:2.5px solid #38bdf8;border-radius:50%;box-shadow:0 0 12px rgba(37,99,235,.55);z-index:3;animation:gulp-ripple 1.25s ease-out both}
.completion-mark{position:absolute;right:8%;top:16%;width:18%;height:18%;z-index:11;animation:complete-pop 1.15s ease-out both}
.completion-mark svg{width:100%;height:100%}
@keyframes idle-float{0%,100%{transform:translate3d(0,0,0) rotate(-3deg)}50%{transform:translate3d(0,-7px,0) rotate(3deg)}}
@keyframes idle-breathe{0%,100%{transform:scale(1,1)}45%{transform:scale(1.035,.965)}}
@keyframes ground-breathe{0%,100%{transform:scale(1.04);opacity:.26}50%{transform:scale(.82);opacity:.14}}
@keyframes scan-look{0%,100%{transform:translate(0,2px) rotate(0deg)}25%,35%{transform:translate(-7px,-5px) rotate(-8deg)}65%,75%{transform:translate(7px,-5px) rotate(8deg)}}
@keyframes scan-bob{0%,100%{transform:scale(1.02,.98)}50%{transform:scale(.96,1.05)}}
@keyframes ready-hop{0%{transform:scale(.94,1.04)}28%{transform:translateY(-14px) scale(1.03,.96)}58%{transform:translateY(4px) scale(1.08,.92)}80%{transform:translateY(-4px) scale(.98,1.03)}100%{transform:translateY(0) scale(1)}}
@keyframes charge-wait{0%,100%{transform:translateY(0) scale(1,1) rotate(0deg)}28%{transform:translateY(4px) scale(1.07,.93) rotate(-4deg)}66%{transform:translateY(-5px) scale(.95,1.06) rotate(4deg)}}
@keyframes gulp-pose{0%{transform:scale(1)}18%{transform:translateY(5px) scale(1.1,.9) rotate(-5deg)}45%{transform:translateY(-4px) scale(.94,1.07) rotate(4deg)}72%{transform:translateY(-7px) scale(.94,1.08) rotate(-2deg)}84%{transform:translateY(4px) scale(1.12,.89) rotate(2deg)}100%{transform:scale(1)}}
@keyframes air-flow{to{stroke-dashoffset:-36}}
@keyframes debris-in{0%{opacity:0;transform:translate(var(--sx),var(--sy)) rotate(var(--angle)) scale(.75)}10%{opacity:1;transform:translate(var(--sx),var(--sy)) rotate(var(--angle)) scale(1)}26%{opacity:1;transform:translate(var(--jx),var(--jy)) rotate(-12deg) scale(1.08)}48%{opacity:1;transform:translate(var(--mx),var(--my)) rotate(50deg) scale(.97)}72%{opacity:1;transform:translate(var(--nx),var(--ny)) rotate(165deg) scale(.8,1.04)}91%{opacity:1;transform:translate(0,0) rotate(265deg) scale(.13,.28)}100%{opacity:0;transform:translate(0,0) rotate(300deg) scale(0)}}
@keyframes scan-trash-fall{0%{opacity:0;transform:translate3d(0,calc(var(--scan-piece-size) * -1),0) rotate(-15deg) scale(.88)}10%{opacity:.82}45%{opacity:.92;transform:translate3d(var(--fall-drift),calc(var(--fall-distance) * .42),0) rotate(calc(var(--fall-spin) * .45)) scale(1)}82%{opacity:.82}100%{opacity:0;transform:translate3d(0,var(--fall-distance),0) rotate(var(--fall-spin)) scale(.9)}}
@keyframes gulp-ripple{0%,64%{opacity:0;transform:translate(-50%,-50%) scale(.4)}76%{opacity:.95}100%{opacity:0;transform:translate(-50%,-50%) scale(2.25)}}
@keyframes happy-bounce{0%,100%{transform:scale(1) rotate(0deg)}30%{transform:translateY(-11px) scale(.95,1.07) rotate(-4deg)}58%{transform:translateY(3px) scale(1.06,.94) rotate(4deg)}80%{transform:translateY(-4px) rotate(-2deg)}}
@keyframes complete-pop{0%{opacity:0;transform:scale(.3) rotate(-15deg)}25%,65%{opacity:1;transform:scale(1) rotate(0)}100%{opacity:0;transform:translateY(-8px) scale(.86)}}
@media(prefers-reduced-motion:reduce){.home-mascot *{animation:none!important;transition:none!important}.meal,.suction-lines,.frog-lick,.scan-debris{display:none}.completion-mark{opacity:1}}
</style>
