<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import mascotImage from '../assets/trashvoid-mascot-pearl.png'
import mascotBodyClean from '../assets/trashvoid-mascot-body-clean.png'
import mascotBodyCleanBlink from '../assets/trashvoid-mascot-body-clean-blink.png'
import mascotArmLeft from '../assets/trashvoid-mascot-arm-left-clean.png'
import mascotArmRight from '../assets/trashvoid-mascot-arm-right-clean.png'
import inspectImage from '../assets/trashvoid-mascot-inspect.png'
import inspectBlinkImage from '../assets/trashvoid-mascot-inspect-blink.png'
import frogImage from '../assets/trashvoid-mascot-frog.png'
import frogClosedImage from '../assets/trashvoid-mascot-frog-closed.png'
import bagImage from '../assets/trashvoid-bag-state.jpg'
import MascotDebrisIcon from './MascotDebrisIcon.vue'
import { maskBagImage } from '../utils/bag-mask.mjs'

const props = defineProps({ size: { type: Number, default: 220 }, state: { type: String, default: 'idle' }, swallowCount: { type: Number, default: 0 }, variant: { type: String, default: 'pearl' } })
const labels = { idle: '等待开始', scanning: '正在扫描文件', ready: '扫描完成，等待清理', cleaning: '正在清理垃圾', success: '清理完成', protected: '文件已保留' }
const label = computed(() => labels[props.state] || labels.idle)
const isFrog = computed(() => props.variant === 'frog')
const useWavingArms = computed(() => !isFrog.value && props.state !== 'scanning')
const characterImage = computed(() => isFrog.value ? frogImage : props.state === 'scanning' ? inspectImage : mascotBodyClean)
const blinkClosed = ref(false)
const visibleCharacterImage = computed(() => {
  if (!blinkClosed.value) return characterImage.value
  if (isFrog.value) return frogClosedImage
  return props.state === 'scanning' ? inspectBlinkImage : mascotBodyCleanBlink
})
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
  for (const src of [mascotBodyCleanBlink, inspectBlinkImage, mascotArmLeft, mascotArmRight]) { const pre = new Image(); pre.src = src }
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
        <img v-if="useWavingArms" class="mascot-arm mascot-arm-left" :src="mascotArmLeft" alt="" draggable="false" aria-hidden="true" />
        <img v-if="useWavingArms" class="mascot-arm mascot-arm-right" :src="mascotArmRight" alt="" draggable="false" aria-hidden="true" />
        <img class="mascot-image" :src="visibleCharacterImage" alt="" draggable="false" />
        <svg v-if="!isFrog && state === 'success' && !reduced" class="celebrate-sparkles" viewBox="0 0 100 100" aria-hidden="true">
          <path d="M18 22 L20 16 L22 22 L28 24 L22 26 L20 32 L18 26 L12 24 Z" fill="#002fa7" />
          <path d="M80 18 L81.5 13 L83 18 L88 19.5 L83 21 L81.5 26 L80 21 L75 19.5 Z" fill="#4f7ee3" />
          <circle cx="84" cy="34" r="2.2" fill="#84a8f2" />
          <circle cx="15" cy="38" r="1.8" fill="#5a87e8" />
        </svg>
        <svg v-if="isFrog && (state === 'cleaning' || meal)" class="frog-lick" viewBox="0 0 100 100" aria-hidden="true">
          <path d="M47 53 C56 56 63 61 69 66 C76 72 80 77 83 83" />
          <path d="M48 54 C57 57 64 62 70 67 C76 73 80 78 82 82" />
        </svg>
        <svg v-if="!isFrog && !reduced && (state === 'cleaning' || meal)" class="suction-lines" viewBox="0 0 100 100" aria-hidden="true">
          <path d="M10 44 Q28 50 44 58" />
          <path d="M12 68 Q30 66 44 62" />
          <path d="M90 44 Q72 50 56 58" />
          <path d="M88 68 Q70 66 56 62" />
        </svg>
        <img v-if="!isFrog && (state === 'cleaning' || meal)" class="portal-detail" :src="mascotImage" alt="" draggable="false" aria-hidden="true" />
        <div v-if="meal" :key="meal.id" class="meal" aria-hidden="true">
          <div v-for="piece in meal.pieces" :key="piece.id" class="debris-flight" :style="pieceStyle(piece)">
            <MascotDebrisIcon class="debris-icon" :type="piece.type" />
          </div>
          <div class="portal-ripple"></div>
        </div>

        <Transition name="prop-swap" mode="out-in" type="transition" :duration="300">
          <svg v-if="isFrog && state === 'scanning'" key="glass" class="state-prop magnifier" viewBox="0 0 80 100" aria-hidden="true">
            <path d="M39 51 62 84" stroke="#002fa7" stroke-width="12" stroke-linecap="round"/>
            <path d="M43 57 61 82" stroke="#84a8f2" stroke-width="5" stroke-linecap="round"/>
            <circle cx="30" cy="32" r="24" fill="#eef4ff" fill-opacity=".75" stroke="#002fa7" stroke-width="5.5"/>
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
.home-mascot{position:relative;display:inline-block;isolation:isolate;overflow:visible;pointer-events:none;user-select:none}
.mascot-ground{position:absolute;left:28%;right:28%;bottom:5%;height:6%;background:#84a8f2;border-radius:50%;filter:blur(7px);opacity:.2;animation:ground-breathe 3.2s ease-in-out infinite}
.character-float,.character-pose{position:absolute;inset:0;transform-origin:50% 56%}
.character-float{animation:idle-float 6.4s ease-in-out infinite;will-change:transform}
.character-pose{animation:idle-breathe 3.2s ease-in-out infinite;will-change:transform}
.mascot-image,.mascot-arm{position:absolute;inset:9%;width:82%;height:82%;object-fit:contain}
.mascot-image{z-index:2}
.mascot-arm{z-index:1;will-change:transform}
.mascot-arm-left{transform-origin:24% 49%;animation:arm-wave-left 2.3s ease-in-out infinite}
.mascot-arm-right{transform-origin:76% 50%;animation:arm-wave-right 2.6s ease-in-out infinite}
.is-cleaning .mascot-arm-left,.is-feeding .mascot-arm-left{animation:arm-work-left .82s ease-in-out infinite}
.is-cleaning .mascot-arm-right,.is-feeding .mascot-arm-right{animation:arm-work-right .82s ease-in-out infinite}
.is-success .mascot-arm-left{animation:arm-cheer-left .85s ease-in-out infinite}
.is-success .mascot-arm-right{animation:arm-cheer-right .85s ease-in-out infinite}
.is-ready .mascot-arm-right{animation:arm-greet-right 1.4s ease-in-out infinite}
.eye-lids{position:absolute;inset:9%;width:82%;height:82%;z-index:3;opacity:0;animation:blink 4.4s linear infinite}
.celebrate-sparkles{position:absolute;inset:0;width:100%;height:100%;z-index:6;pointer-events:none;animation:sparkle-pop 1.3s ease-in-out infinite}
.state-prop{position:absolute;z-index:10;object-fit:contain;filter:drop-shadow(0 3px 4px rgba(0,47,167,.18))}
.magnifier{left:68%;top:24%;width:27%;height:39%;transform-origin:65% 84%;animation:glass-look 2.2s ease-in-out infinite}
.prop-bag{right:2%;top:50%;width:33%;height:39%;transform-origin:48% 10%;animation:bag-swing 2.1s ease-in-out infinite}
.is-scanning .character-float{animation:scan-look 2.3s ease-in-out infinite}
.is-scanning .character-pose{animation:scan-bob 1.15s ease-in-out infinite}
.is-ready .character-pose{animation:ready-hop .7s cubic-bezier(.2,.65,.25,1) both}
.is-cleaning .character-pose{animation:charge-wait 1.25s ease-in-out infinite}
.is-success .character-pose{animation:happy-bounce .95s ease-in-out infinite}
.is-feeding .character-pose{animation:gulp-pose 1.25s linear both}
.is-feeding .eye-lids{animation:savor 1.25s linear both}
.suction-lines{position:absolute;inset:0;width:100%;height:100%;z-index:4;fill:none;stroke:#2e5fd1;stroke-width:.85;stroke-linecap:round;stroke-dasharray:3 6;opacity:.34;animation:air-flow .65s linear infinite}
.is-feeding .suction-lines{opacity:.72}
.frog-lick{position:absolute;inset:0;width:100%;height:100%;z-index:4;overflow:visible;fill:none;stroke:#b5fff0;stroke-linecap:round;stroke-width:1.2;stroke-dasharray:12 25;filter:drop-shadow(0 0 3px #15d8b8);opacity:.8;animation:tongue-lick 1.25s ease-in-out both}
.frog-lick path+path{stroke:#4de6c5;stroke-width:2.4;stroke-dasharray:none;opacity:.65}
.is-frog .mascot-image{filter:drop-shadow(0 9px 12px #2aa88d33)}
.is-frog.is-scanning .mascot-image{animation:frog-scan-look 2.8s ease-in-out infinite}
.is-frog.is-cleaning .mascot-image,.is-frog.is-feeding .mascot-image{animation:frog-lick-body 1.25s ease-in-out infinite}
.portal-detail{position:absolute;inset:9%;width:82%;height:82%;z-index:3;object-fit:contain;clip-path:ellipse(17% 14% at 50.5% 61%);transform-origin:50.5% 61%;animation:mouth-breathe 1.8s ease-in-out infinite}
.is-feeding .portal-detail{animation:mouth-gulp 1.25s linear both}
.meal{position:absolute;inset:0;z-index:5;overflow:visible}
.debris-flight{position:absolute;left:50.4%;top:59.5%;width:0;height:0;transform-origin:0 0;animation:debris-in 1.08s cubic-bezier(.42,0,.88,.56) var(--delay) both}
.debris-icon{position:absolute;left:calc(var(--piece-size) / -2);top:calc(var(--piece-size) / -2);width:var(--piece-size);height:var(--piece-size);filter:drop-shadow(0 2px 2px #3c7ea433)}
.scan-debris{position:absolute;inset:0;z-index:5;overflow:hidden;pointer-events:none}
.scan-debris-flight{position:absolute;left:calc(var(--lane) - var(--scan-piece-size) / 2);top:0;width:var(--scan-piece-size);height:var(--scan-piece-size);opacity:0;will-change:transform,opacity;animation:scan-trash-fall var(--fall-time) linear var(--fall-delay) infinite}
.scan-trash-icon{display:block;width:100%;height:100%;filter:drop-shadow(0 1px 1px #6588a22b)}
.portal-ripple{position:absolute;left:50%;top:60%;width:20%;height:18%;border:2px solid #84a8f2;border-radius:50%;box-shadow:0 0 10px rgba(0,47,167,.55);z-index:3;animation:gulp-ripple 1.25s ease-out both}
.completion-mark{position:absolute;right:13%;top:24%;width:16%;height:16%;z-index:11;animation:complete-pop 1.15s ease-out both}
.completion-mark svg{width:100%;height:100%}
.prop-swap-enter-active,.prop-swap-leave-active{transition:opacity .22s,scale .3s,translate .3s}
.prop-swap-enter-from{opacity:0;scale:.65;translate:0 10px}.prop-swap-leave-to{opacity:0;scale:.6;translate:0 14px}
@keyframes idle-float{
  0%,100%{transform:translate3d(0px,0px,0) rotate(-6deg)}
  12.5%{transform:translate3d(16px,-15px,0) rotate(11deg)}
  25%{transform:translate3d(24px,-20px,0) rotate(19deg)}
  37.5%{transform:translate3d(6px,-22px,0) rotate(5deg)}
  50%{transform:translate3d(-18px,-14px,0) rotate(-16deg)}
  62.5%{transform:translate3d(-24px,4px,0) rotate(-20deg)}
  75%{transform:translate3d(-11px,16px,0) rotate(-9deg)}
  87.5%{transform:translate3d(12px,14px,0) rotate(11deg)}
}
@keyframes idle-breathe{0%,100%{transform:scale(1,1)}35%{transform:scale(1.055,.948)}70%{transform:scale(.965,1.045)}}
@keyframes arm-wave-left{0%,100%{transform:rotate(-15deg)}50%{transform:rotate(22deg)}}
@keyframes arm-wave-right{0%,100%{transform:rotate(16deg)}50%{transform:rotate(-22deg)}}
@keyframes arm-work-left{0%,100%{transform:rotate(-18deg)}50%{transform:rotate(24deg)}}
@keyframes arm-work-right{0%,100%{transform:rotate(18deg)}50%{transform:rotate(-24deg)}}
@keyframes arm-cheer-left{0%,100%{transform:rotate(-12deg)}45%{transform:rotate(26deg)}}
@keyframes arm-cheer-right{0%,100%{transform:rotate(12deg)}45%{transform:rotate(-26deg)}}
@keyframes arm-greet-right{0%,100%{transform:rotate(0deg)}25%{transform:rotate(-24deg)}45%{transform:rotate(-6deg)}65%{transform:rotate(-22deg)}}
@keyframes ground-breathe{0%,100%{transform:scale(1.05);opacity:.24}50%{transform:scale(.72);opacity:.10}}
@keyframes blink{0%,38%,44%,100%{opacity:0}40%,42.5%{opacity:1}}
@keyframes scan-look{0%,100%{transform:translate(0,4px) rotate(0deg)}22%,34%{transform:translate(-14px,-11px) rotate(-14deg)}62%,76%{transform:translate(15px,-13px) rotate(14deg)}}
@keyframes scan-bob{0%,100%{transform:scale(1.03,.97)}50%{transform:scale(.94,1.07)}}
@keyframes glass-look{0%,100%{transform:rotate(-12deg)}25%,35%{transform:rotate(-25deg) translate(-5px,-3px)}65%,75%{transform:rotate(8deg) translate(1px,2px)}}
@keyframes ready-hop{0%{transform:scale(.94,1.04)}28%{transform:translateY(-15px) scale(1.03,.96)}58%{transform:translateY(4px) scale(1.08,.92)}80%{transform:translateY(-4px) scale(.98,1.03)}100%{transform:translateY(0) scale(1)}}
@keyframes bag-swing{0%,100%{transform:rotate(-11deg)}35%{transform:rotate(9deg)}65%{transform:rotate(-6deg)}}
@keyframes charge-wait{0%,100%{transform:translateY(0) scale(1,1) rotate(0deg)}28%{transform:translateY(5px) scale(1.08,.92) rotate(-5deg)}66%{transform:translateY(-6px) scale(.95,1.06) rotate(5deg)}}
@keyframes gulp-pose{0%{transform:scale(1)}18%{transform:translateY(6px) scale(1.12,.88) rotate(-6deg)}42%{transform:translateY(-5px) scale(.94,1.08) rotate(5deg)}68%{transform:translateY(-9px) scale(.93,1.10) rotate(-3deg)}80%{transform:translateY(5px) scale(1.15,.87) rotate(3deg)}90%{transform:translateY(-4px) scale(.97,1.05)}100%{transform:scale(1)}}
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
@keyframes happy-bounce{0%,100%{transform:scale(1) rotate(0deg)}28%{transform:translateY(-14px) scale(.95,1.08) rotate(-4deg)}55%{transform:translateY(4px) scale(1.07,.93) rotate(4deg)}78%{transform:translateY(-5px) rotate(-2deg)}}
@keyframes sparkle-pop{0%,100%{opacity:.55;transform:scale(.92)}50%{opacity:1;transform:scale(1.06)}}
@keyframes complete-pop{0%{opacity:0;transform:scale(.3) rotate(-15deg)}25%,65%{opacity:1;transform:scale(1) rotate(0)}100%{opacity:0;transform:translateY(-9px) scale(.85)}}
@media(prefers-reduced-motion:reduce){.home-mascot *{animation:none!important;transition:none!important}.eye-lids,.meal,.suction-lines,.frog-lick,.scan-debris{display:none}.completion-mark{opacity:1}}
</style>
