<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import mascotImage from '../assets/trashvoid-mascot-pearl.jpg'
import frogImage from '../assets/trashvoid-mascot-frog.png'
import frogClosedImage from '../assets/trashvoid-mascot-frog-closed.png'
import bagImage from '../assets/trashvoid-bag-state.jpg'
import MascotDebrisIcon from './MascotDebrisIcon.vue'
import { maskBagImage } from '../utils/bag-mask.mjs'

const props = defineProps({ size: { type: Number, default: 220 }, state: { type: String, default: 'idle' }, swallowCount: { type: Number, default: 0 }, variant: { type: String, default: 'pearl' } })
const labels = { idle: '等待开始', scanning: '正在扫描文件', ready: '扫描完成，等待清理', cleaning: '正在清理垃圾', success: '清理完成', protected: '文件已保留' }
const label = computed(() => labels[props.state] || labels.idle)
const isFrog = computed(() => props.variant === 'frog')
const characterImage = computed(() => isFrog.value ? frogImage : mascotImage)
const blinkClosed = ref(false)
const visibleCharacterImage = computed(() => isFrog.value && blinkClosed.value ? frogClosedImage : characterImage.value)
const bagSrc = ref(bagImage)
const meal = ref(null)
const pending = ref(0)
const reduced = ref(false)
let timer, blinkTimer, blinkOpenTimer, media, bagWorker, batchId = 0, mounted = false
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
  return { '--lane': `${piece.lane}%`, '--fall-time': `${piece.duration}s`, '--fall-delay': `${piece.delay}s`,
    '--fall-drift': `${piece.drift * props.size}px`, '--fall-spin': `${piece.spin}deg` }
}

function clearMeals() {
  clearTimeout(timer); timer = null; meal.value = null; pending.value = 0
}
function startMeal() {
  if (reduced.value || meal.value || pending.value <= 0 || !['cleaning', 'success'].includes(props.state)) return
  const count = Math.min(3, pending.value), id = ++batchId
  pending.value -= count
  meal.value = { id, pieces: Array.from({ length: count }, (_, index) => ({
    id: `${id}-${index}`, type: (id + index) % 6, side: (id + index) % 2 ? -1 : 1,
    bend: [0.08, -0.12, 0.02][index], delay: index * 65
  })) }
  timer = setTimeout(() => {
    meal.value = null
    timer = setTimeout(startMeal, 100)
  }, MEAL_MS)
}
function pieceStyle(piece) {
  const size = props.size
  return {
    '--sx': `${piece.side * size * 0.41}px`, '--sy': `${piece.bend * size}px`,
    '--jx': `${piece.side * size * 0.4}px`, '--jy': `${(piece.bend + 0.025) * size}px`,
    '--mx': `${piece.side * size * 0.29}px`, '--my': `${(piece.bend - piece.side * 0.09) * size}px`,
    '--nx': `${piece.side * size * 0.12}px`, '--ny': `${-piece.bend * size * 0.45}px`,
    '--angle': `${piece.side * -18}deg`, '--delay': `${piece.delay}ms`
  }
}
function clearBlink() {
  clearTimeout(blinkTimer); clearTimeout(blinkOpenTimer)
  blinkTimer = null; blinkOpenTimer = null; blinkClosed.value = false
}
function scheduleBlink() {
  clearTimeout(blinkTimer); clearTimeout(blinkOpenTimer)
  blinkTimer = null; blinkOpenTimer = null
  if (!mounted || reduced.value || !isFrog.value) { blinkClosed.value = false; return }
  blinkTimer = setTimeout(() => {
    blinkClosed.value = true
    blinkOpenTimer = setTimeout(() => { blinkClosed.value = false; scheduleBlink() }, 135)
  }, 3600 + Math.random() * 2200)
}
watch([() => props.state, () => props.swallowCount], ([state, count], old = []) => {
  const [previousState, previousCount = 0] = old
  if (!['cleaning', 'success'].includes(state)) { clearMeals(); return }
  if (state === 'cleaning' && previousState !== 'cleaning') clearMeals()
  const delta = Math.max(0, Number(count) - Number(previousCount))
  if (!reduced.value && delta > 0) {
    // Coalesce large batches into a handful of representative pieces. The real
    // count/progress remains in the dashboard, never in this visual queue.
    pending.value = Math.min(6, pending.value + Math.min(3, delta))
    startMeal()
  }
}, { immediate: true })
watch([isFrog, () => reduced.value], scheduleBlink)

function motionPreference(event) { reduced.value = event.matches; if (event.matches) clearMeals(); scheduleBlink() }
async function loadBag() {
  // Remove only white pixels connected to the image border, preserving the bag's
  // opaque white body. This is the same edge mask used by the existing mascot.
  const image = new Image()
  await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; image.src = bagImage })
  if (!mounted) return
  if (typeof Worker !== 'undefined' && typeof createImageBitmap === 'function' && typeof OffscreenCanvas !== 'undefined') {
    let bitmap
    try {
      bitmap = await createImageBitmap(image)
      if (!mounted) { bitmap.close(); return }
      const src = await new Promise((resolve, reject) => {
        bagWorker = new Worker(new URL('../workers/bag-mask.js', import.meta.url), { type: 'module' })
        bagWorker.onmessage = ({ data }) => data.error ? reject(Error('Image processing failed')) : resolve(data.src)
        bagWorker.onerror = reject
        bagWorker.postMessage(bitmap, [bitmap])
        bitmap = null
      })
      if (mounted) bagSrc.value = src
      return
    } catch {} finally { bitmap?.close(); bagWorker?.terminate(); bagWorker = null }
  }
  if (!mounted) return
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth; canvas.height = image.naturalHeight
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return
  context.drawImage(image, 0, 0)
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
  maskBagImage(pixels)
  context.putImageData(pixels, 0, 0)
  if (mounted) bagSrc.value = canvas.toDataURL('image/png')
}
onMounted(() => {
  mounted = true
  media = window.matchMedia('(prefers-reduced-motion: reduce)')
  motionPreference(media); media.addEventListener('change', motionPreference)
  loadBag().catch(() => {})
})
onBeforeUnmount(() => { mounted = false; bagWorker?.terminate(); bagWorker = null; clearMeals(); clearBlink(); media?.removeEventListener('change', motionPreference) })
</script>

<template>
  <div class="trashvoid-mascot home-mascot" :class="[`is-${state}`, { 'is-feeding': !!meal, 'is-frog': isFrog }]"
    :style="{ width: size + 'px', height: size + 'px', '--piece-size': size * 0.125 + 'px', '--scan-piece-size': size * 0.095 + 'px', '--fall-distance': size * 0.96 + 'px' }" role="img" :aria-label="label">
    <div class="mascot-ground" aria-hidden="true"></div>
    <div class="character-float">
      <div class="character-pose">
        <div v-if="state === 'scanning' && !reduced" class="scan-debris" aria-hidden="true">
          <div v-for="piece in scanDebris" :key="piece.id" class="scan-debris-flight" :style="scanPieceStyle(piece)">
            <MascotDebrisIcon class="scan-trash-icon" :type="piece.type" />
          </div>
        </div>
        <img class="mascot-image" :src="visibleCharacterImage" alt="" draggable="false" />
        <svg v-if="!isFrog" class="eye-lids" viewBox="0 0 100 100" aria-hidden="true">
          <g transform="rotate(17 43 33)"><ellipse cx="43" cy="33" rx="4.7" ry="8.2" fill="#e8f5fc" /><path d="M39.6 33 Q43 35 46.5 33" fill="none" stroke="#062640" stroke-width="1.15" stroke-linecap="round" /></g>
          <g transform="rotate(14 61.7 36)"><ellipse cx="61.7" cy="36" rx="4.8" ry="8.4" fill="#e8f5fc" /><path d="M58.2 36 Q61.7 38 65.1 36" fill="none" stroke="#062640" stroke-width="1.15" stroke-linecap="round" /></g>
        </svg>
        <svg v-if="!isFrog && (state === 'cleaning' || meal)" class="suction-lines" viewBox="0 0 100 100" aria-hidden="true">
          <path d="M3 58 C16 46 28 46 44 58 M97 65 C82 76 67 76 56 62 M8 72 C24 72 33 61 45 60" />
        </svg>
        <svg v-if="isFrog && (state === 'cleaning' || meal)" class="frog-lick" viewBox="0 0 100 100" aria-hidden="true">
          <path d="M47 53 C56 56 63 61 69 66 C76 72 80 77 83 83" />
          <path d="M48 54 C57 57 64 62 70 67 C76 73 80 78 82 82" />
        </svg>
        <img v-if="!isFrog && (state === 'cleaning' || meal)" class="portal-detail" :src="mascotImage" alt="" draggable="false" aria-hidden="true" />
        <div v-if="meal" :key="meal.id" class="meal" aria-hidden="true">
          <div v-for="piece in meal.pieces" :key="piece.id" class="debris-flight" :style="pieceStyle(piece)">
            <MascotDebrisIcon class="debris-icon" :type="piece.type" />
          </div>
          <div class="portal-ripple"></div>
        </div>

        <Transition name="prop-swap" mode="out-in" type="transition" :duration="300">
          <svg v-if="state === 'scanning'" key="glass" class="state-prop magnifier" viewBox="0 0 80 100" aria-hidden="true">
            <path d="M39 51 62 84" stroke="#14658f" stroke-width="13" stroke-linecap="round"/>
            <path d="M43 57 61 82" stroke="#b2eff7" stroke-width="6" stroke-linecap="round"/>
            <circle cx="30" cy="32" r="24" fill="#e9faff" fill-opacity=".7" stroke="#3bcbe9" stroke-width="6"/>
            <circle cx="30" cy="32" r="19" fill="none" stroke="#fff" stroke-width="2"/>
            <path d="M17 30q2-10 12-11" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/>
          </svg>
          <img v-else-if="state === 'ready'" key="bag" class="state-prop prop-bag" :src="bagSrc" alt="" draggable="false" />
        </Transition>
      </div>
    </div>
    <div v-if="state === 'success' && !meal && pending === 0" class="completion-mark" aria-hidden="true">
      <svg viewBox="0 0 32 32"><circle cx="16" cy="16" r="14" fill="#29c89d"/><path d="m9 16 5 5 9-10" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </div>
  </div>
</template>

<style scoped>
.home-mascot{position:relative;display:inline-block;isolation:isolate;overflow:hidden;contain:layout paint;pointer-events:none;user-select:none}
.mascot-ground{position:absolute;left:26%;right:23%;bottom:5%;height:7%;background:#b5d8eb;border-radius:50%;filter:blur(7px);opacity:.2;animation:ground-breathe 4.8s ease-in-out infinite}
.character-float,.character-pose{position:absolute;inset:0;transform-origin:50% 60%}
.character-float{animation:idle-float 4.8s ease-in-out infinite}
.character-pose{animation:idle-breathe 4.8s ease-in-out infinite}
.mascot-image{position:absolute;inset:7%;width:86%;height:86%;object-fit:contain;border-radius:42%;z-index:2}
.eye-lids{position:absolute;inset:0;width:100%;height:100%;z-index:3;opacity:0;animation:blink 5.6s linear infinite}
.state-prop{position:absolute;z-index:10;object-fit:contain;filter:drop-shadow(0 3px 4px #8ab9d633)}
.magnifier{left:68%;top:24%;width:27%;height:39%;transform-origin:65% 84%;animation:glass-look 2.8s ease-in-out infinite}
.prop-bag{right:2%;top:50%;width:33%;height:39%;transform-origin:48% 10%;animation:bag-swing 2.6s ease-in-out infinite}
.is-scanning .character-float{animation:scan-look 2.8s ease-in-out infinite}
.is-scanning .character-pose{animation:scan-bob 1.4s ease-in-out infinite}
.is-ready .character-pose{animation:ready-hop .7s cubic-bezier(.2,.65,.25,1) both}
.is-cleaning .character-pose{animation:charge-wait 1.8s ease-in-out infinite}
.is-success .character-pose{animation:happy-bounce .85s ease-out both}
.is-feeding .character-pose{animation:gulp-pose 1.25s linear both}
.is-feeding .eye-lids{animation:savor 1.25s linear both}
.suction-lines{position:absolute;inset:0;width:100%;height:100%;z-index:4;fill:none;stroke:#38cdec;stroke-width:.7;stroke-linecap:round;stroke-dasharray:3 6;opacity:.28;animation:air-flow .65s linear infinite}
.is-feeding .suction-lines{opacity:.65}
.frog-lick{position:absolute;inset:0;width:100%;height:100%;z-index:4;overflow:visible;fill:none;stroke:#b5fff0;stroke-linecap:round;stroke-width:1.2;stroke-dasharray:12 25;filter:drop-shadow(0 0 3px #15d8b8);opacity:.8;animation:tongue-lick 1.25s ease-in-out both}
.frog-lick path+path{stroke:#4de6c5;stroke-width:2.4;stroke-dasharray:none;opacity:.65}
.is-frog .mascot-image{filter:drop-shadow(0 9px 12px #2aa88d33)}
.is-frog.is-scanning .mascot-image{animation:frog-scan-look 2.8s ease-in-out infinite}
.is-frog.is-cleaning .mascot-image,.is-frog.is-feeding .mascot-image{animation:frog-lick-body 1.25s ease-in-out infinite}
.portal-detail{position:absolute;inset:7%;width:86%;height:86%;z-index:3;object-fit:contain;border-radius:42%;clip-path:ellipse(17% 14% at 50.5% 61%);transform-origin:50.5% 61%;animation:mouth-breathe 1.8s ease-in-out infinite}
.is-feeding .portal-detail{animation:mouth-gulp 1.25s linear both}
.meal{position:absolute;inset:0;z-index:5;overflow:hidden}
.debris-flight{position:absolute;left:50.4%;top:59.5%;width:0;height:0;transform-origin:0 0;animation:debris-in 1.08s cubic-bezier(.42,0,.88,.56) var(--delay) both}
.debris-icon{position:absolute;left:calc(var(--piece-size) / -2);top:calc(var(--piece-size) / -2);width:var(--piece-size);height:var(--piece-size);filter:drop-shadow(0 2px 2px #3c7ea433)}
.scan-debris{position:absolute;inset:0;z-index:5;overflow:hidden;pointer-events:none}
.scan-debris-flight{position:absolute;left:calc(var(--lane) - var(--scan-piece-size) / 2);top:0;width:var(--scan-piece-size);height:var(--scan-piece-size);opacity:0;will-change:transform,opacity;animation:scan-trash-fall var(--fall-time) linear var(--fall-delay) infinite}
.scan-trash-icon{display:block;width:100%;height:100%;filter:drop-shadow(0 1px 1px #6588a22b)}
.portal-ripple{position:absolute;left:50.4%;top:59.5%;width:18%;height:15%;border:2px solid #a3f6ff;border-radius:50%;box-shadow:0 0 9px #16d6ee;z-index:3;animation:gulp-ripple 1.25s ease-out both}
.completion-mark{position:absolute;right:13%;top:24%;width:16%;height:16%;z-index:11;animation:complete-pop 1.15s ease-out both}
.completion-mark svg{width:100%;height:100%}
.prop-swap-enter-active,.prop-swap-leave-active{transition:opacity .22s,scale .3s,translate .3s}
.prop-swap-enter-from{opacity:0;scale:.65;translate:0 10px}.prop-swap-leave-to{opacity:0;scale:.6;translate:0 14px}
@keyframes idle-float{0%,100%{transform:translateY(1px) rotate(-1deg)}50%{transform:translateY(-5px) rotate(1deg)}}
@keyframes idle-breathe{0%,100%{transform:scale(1,1)}50%{transform:scale(1.015,.99)}}
@keyframes ground-breathe{0%,100%{transform:scale(1);opacity:.23}50%{transform:scale(.85);opacity:.13}}
@keyframes blink{0%,39%,43%,100%{opacity:0}40%,42%{opacity:1}}
@keyframes scan-look{0%,100%{transform:translate(0,0) rotate(0)}20%,32%{transform:translate(-5px,-2px) rotate(-5deg)}60%,74%{transform:translate(5px,-3px) rotate(5deg)}}
@keyframes scan-bob{0%,100%{transform:scale(1,1)}50%{transform:scale(.985,1.025)}}
@keyframes glass-look{0%,100%{transform:rotate(-12deg)}25%,35%{transform:rotate(-25deg) translate(-5px,-3px)}65%,75%{transform:rotate(8deg) translate(1px,2px)}}
@keyframes ready-hop{0%{transform:scale(.96,1.025)}28%{transform:translateY(-11px) scale(1.015,.98)}58%{transform:translateY(3px) scale(1.06,.94)}80%{transform:translateY(-3px) scale(.99,1.015)}100%{transform:translateY(0) scale(1)}}
@keyframes bag-swing{0%,100%{transform:rotate(-7deg)}35%{transform:rotate(5deg)}65%{transform:rotate(-3deg)}}
@keyframes charge-wait{0%,100%{transform:scale(1,1)}50%{transform:translateY(2px) scale(1.035,.965)}}
@keyframes gulp-pose{0%{transform:scale(1)}18%{transform:translateY(3px) scale(1.07,.92) rotate(-2deg)}42%{transform:translateY(-2px) scale(.97,1.045) rotate(1deg)}68%{transform:translateY(-4px) scale(.96,1.065)}80%{transform:translateY(2px) scale(1.105,.94)}90%{transform:translateY(-3px) scale(.98,1.035)}100%{transform:scale(1)}}
@keyframes savor{0%,72%,90%,100%{opacity:0}77%,85%{opacity:1}}
@keyframes air-flow{to{stroke-dashoffset:-36}}
@keyframes mouth-breathe{0%,100%{transform:rotate(-18deg) scale(.96)}50%{transform:rotate(-24deg) scale(1.08)}}
@keyframes mouth-gulp{0%{transform:rotate(-18deg) scale(1)}24%{transform:rotate(-24deg) scale(.84)}66%{transform:rotate(-5deg) scale(1.17)}83%{transform:rotate(-18deg) scale(.87)}100%{transform:rotate(-18deg) scale(1)}}
@keyframes debris-in{0%{opacity:0;transform:translate(var(--sx),var(--sy)) rotate(var(--angle)) scale(.75)}10%{opacity:1;transform:translate(var(--sx),var(--sy)) rotate(var(--angle)) scale(1)}26%{opacity:1;transform:translate(var(--jx),var(--jy)) rotate(-12deg) scale(1.08)}48%{opacity:1;transform:translate(var(--mx),var(--my)) rotate(50deg) scale(.97)}72%{opacity:1;transform:translate(var(--nx),var(--ny)) rotate(165deg) scale(.8,1.04)}91%{opacity:1;transform:translate(0,0) rotate(265deg) scale(.13,.28)}100%{opacity:0;transform:translate(0,0) rotate(300deg) scale(0)}}
@keyframes scan-trash-fall{0%{opacity:0;transform:translate3d(0,calc(var(--scan-piece-size) * -1),0) rotate(-15deg) scale(.88)}10%{opacity:.78}45%{opacity:.9;transform:translate3d(var(--fall-drift),calc(var(--fall-distance) * .42),0) rotate(calc(var(--fall-spin) * .45)) scale(1)}82%{opacity:.78}100%{opacity:0;transform:translate3d(0,var(--fall-distance),0) rotate(var(--fall-spin)) scale(.9)}}
@keyframes gulp-ripple{0%,67%{opacity:0;transform:translate(-50%,-50%) rotate(-18deg) scale(.4)}76%{opacity:.95}100%{opacity:0;transform:translate(-50%,-50%) rotate(-18deg) scale(2.25)}}
@keyframes tongue-lick{0%{opacity:0;stroke-dashoffset:34;transform:translate(-2px,1px) scale(.92)}24%{opacity:.25}58%{opacity:.95;stroke-dashoffset:0;transform:translate(1px,-1px) scale(1.03)}82%{opacity:.45}100%{opacity:0;stroke-dashoffset:-30;transform:translate(-1px,1px) scale(.96)}}
@keyframes frog-lick-body{0%,100%{transform:translateY(0) rotate(0deg) scale(1)}24%{transform:translateY(2px) rotate(-1deg) scale(1.015,.99)}55%{transform:translateY(-2px) rotate(1deg) scale(.99,1.015)}78%{transform:translateY(1px) rotate(0deg) scale(1.01,.995)}}
@keyframes frog-scan-look{0%,100%{transform:translate(0,0) rotate(0)}24%,36%{transform:translate(-3px,-2px) rotate(-1deg)}64%,76%{transform:translate(3px,-1px) rotate(1deg)}}
@keyframes happy-bounce{0%{transform:scale(1)}25%{transform:translateY(-9px) scale(.98,1.04)}52%{transform:translateY(2px) scale(1.04,.97)}78%{transform:translateY(-3px)}100%{transform:scale(1)}}
@keyframes complete-pop{0%{opacity:0;transform:scale(.3) rotate(-15deg)}25%,65%{opacity:1;transform:scale(1) rotate(0)}100%{opacity:0;transform:translateY(-9px) scale(.85)}}
@media(prefers-reduced-motion:reduce){.home-mascot *{animation:none!important;transition:none!important}.eye-lids,.meal,.suction-lines,.frog-lick,.scan-debris{display:none}.completion-mark{opacity:1}}
</style>
