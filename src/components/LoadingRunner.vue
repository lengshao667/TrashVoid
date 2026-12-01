<script setup>
import { computed, getCurrentInstance, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import MascotDebrisIcon from './MascotDebrisIcon.vue'
import RunnerCharacter from './RunnerCharacter.vue'
import RunnerObstacleIcon from './RunnerObstacleIcon.vue'
import { absorbRunner, advanceRunner, createRunner, jumpRunner, runnerMouth, runnerPose, runnerX, startRunner, suctionArea, RUNNER_WIDTH, RUNNER_HEIGHT, RUNNER_TRACK_HEIGHT, RUNNER_GROUND_OFFSET, SUCTION_DURATION } from '../utils/loading-runner.mjs'

defineProps({ compact: Boolean })
const root = ref(null), track = ref(null)
let game = createRunner(), animation = 0, lastTime = 0, resize, visibility, mounted = false, inView = true
const frame = shallowRef({ ...game })
const range = computed(() => suctionArea(frame.value))
const rangeId = 'runner-range-' + getCurrentInstance().uid
const running = computed(() => frame.value.status === 'running')
const actionLabel = computed(() => ({ idle: '开始玩', paused: '继续', over: '再来一次', running: '暂停' })[frame.value.status])
const hint = computed(() => ({ idle: '左键跳跃 · 右键黑洞吸取 +1', paused: '已暂停', over: '撞到垃圾桶了，再来？', running: '左键跳跃 · 右键黑洞吸取' })[frame.value.status])
const trackLabel = computed(() => running.value ? '鼠标左键跳跃，右键吸取蓝色范围内的垃圾；吊着的垃圾要跳起来吸。空格或上箭头跳跃，Enter 吸取，Esc 暂停' : actionLabel.value + '团子跑酷小游戏')
const cloudShift = computed(() => (frame.value.distance * 0.24) % Math.max(480, (frame.value.width || 720) + 180))

function publish() { frame.value = { ...game, entities: game.entities.map(item => ({ ...item })), effects: game.effects.map(effect => ({ ...effect })) } }
function effectStyle(effect) {
  const progress = Math.min(1, effect.age / effect.duration), pull = 1 - (1 - progress) ** 3, mouth = runnerMouth(frame.value)
  const x = (effect.x + effect.width / 2) * (1 - pull) + mouth.x * pull
  const bottom = (effect.bottom + effect.height / 2) * (1 - pull) + mouth.bottom * pull + Math.sin(progress * Math.PI) * 18
  return { bottom: RUNNER_GROUND_OFFSET + bottom - 21 + 'px', transform: `translateX(${x - 21}px) rotate(${progress * 150}deg) scale(${1 - progress * .85})`, opacity: 1 - progress * .6 }
}
function stopAnimation() { cancelAnimationFrame(animation); animation = 0; lastTime = 0 }
function pause() {
  if (game.status !== 'running') return
  game.status = 'paused'; stopAnimation(); publish()
}
function tick(now) {
  animation = 0
  if (!mounted || game.status !== 'running') return
  if (document.hidden || !inView) { pause(); return }
  if (!lastTime) lastTime = now
  if (now - lastTime >= 1000 / 30) {
    advanceRunner(game, (now - lastTime) / 1000); lastTime = now; publish()
  }
  if (game.status === 'running') animation = requestAnimationFrame(tick)
}
function begin() {
  if (document.hidden || !inView) return
  if (game.status === 'paused') game.status = 'running'
  else startRunner(game)
  publish(); stopAnimation(); animation = requestAnimationFrame(tick)
}
function act() {
  if (game.status === 'running') jump()
  else begin()
}
function suck() {
  if (game.status !== 'running') return
  absorbRunner(game); publish(); track.value?.focus({ preventScroll: true })
}
function jump() { if (game.status === 'running') { jumpRunner(game); publish(); track.value?.focus({ preventScroll: true }) } }
function control() {
  if (running.value) pause()
  else { begin(); track.value?.focus({ preventScroll: true }) }
}
function key(event) {
  if (!['Space', 'ArrowUp', 'Enter', 'Escape'].includes(event.code)) return
  event.preventDefault(); event.stopPropagation()
  if (event.repeat) return
  if (event.code === 'Escape') pause()
  else if (event.code === 'Enter') suck()
  else { if (!running.value) begin(); jump() }
}
function focusOut(event) { if (!root.value?.contains(event.relatedTarget)) pause() }
function pageVisibility() { if (document.hidden) pause() }
function updateWidth() {
  const width = Math.max(240, track.value?.clientWidth || 720)
  if (Math.abs(game.width - width) < 1) return
  pause()
  for (const item of [...game.entities, ...game.effects]) item.x *= width / game.width
  game.width = width; publish()
}
onMounted(() => {
  mounted = true; updateWidth()
  resize = new ResizeObserver(updateWidth); resize.observe(track.value)
  visibility = new IntersectionObserver(entries => { inView = entries[0].isIntersecting; if (!inView) pause() })
  visibility.observe(track.value)
  document.addEventListener('visibilitychange', pageVisibility)
  window.addEventListener('blur', pause)
})
onBeforeUnmount(() => {
  mounted = false; stopAnimation(); resize?.disconnect(); visibility?.disconnect()
  document.removeEventListener('visibilitychange', pageVisibility); window.removeEventListener('blur', pause)
})
</script>

<template>
  <section ref="root" class="loading-runner" :class="{ 'is-compact': compact }" :style="{ '--runner-track-height': RUNNER_TRACK_HEIGHT + 'px', '--runner-ground-offset': RUNNER_GROUND_OFFSET + 'px' }" aria-label="等待时的团子跑酷小游戏" @focusout="focusOut">
    <div class="runner-toolbar">
      <span class="runner-badge">团子跑酷</span>
      <span class="runner-hint">{{ hint }}</span>
      <span class="runner-score">{{ frame.score }} 分</span>
      <button v-if="running" type="button" class="runner-control runner-jump" aria-label="跳过路障" @click="jump">跳跃</button>
      <button v-if="running" type="button" class="runner-control runner-suck" aria-label="吸取范围内的垃圾" @click="suck">黑洞吸取</button>
      <button type="button" class="runner-control runner-state" @click="control">{{ actionLabel }}</button>
    </div>
    <button ref="track" type="button" class="runner-track" :class="{ 'is-running': running }" :aria-label="trackLabel" @click="act" @contextmenu.prevent="suck" @keydown="key">
      <!-- V2 Parallax Stylized Sky Clouds -->
      <span
        v-for="(cx, idx) in [80, 320, 580]"
        :key="idx"
        class="runner-cloud"
        :style="{
          left: (((cx - cloudShift) % ((frame.width || 720) + 180) + (frame.width || 720) + 180) % ((frame.width || 720) + 180)) - 90 + 'px',
          top: (22 + (idx % 2) * 26) + 'px',
          width: (74 + idx * 14) + 'px'
        }"
        aria-hidden="true"
      ></span>

      <span class="runner-ground" :style="{ backgroundPositionX: -frame.distance + 'px' }" aria-hidden="true"></span>

      <span class="runner-character" :style="{ width: RUNNER_WIDTH + 'px', height: RUNNER_HEIGHT + 'px', transform: `translate(${runnerX(frame)}px, ${-frame.y}px)` }" aria-hidden="true">
        <RunnerCharacter :pose="runnerPose(frame)" :height="frame.y" :distance="frame.distance" :sucking="frame.suction > 0" :suction-progress="1 - frame.suction / SUCTION_DURATION" />
      </span>

      <svg v-if="frame.suction > 0" class="runner-suction-range" :viewBox="`0 0 ${range.width} ${range.height}`" :style="{ left: range.left + 'px', bottom: RUNNER_GROUND_OFFSET + range.bottom + 'px', width: range.width + 'px', height: range.height + 'px', opacity: Math.min(1, frame.suction / .1) }" aria-hidden="true" focusable="false">
        <defs>
          <linearGradient :id="rangeId">
            <stop offset="0" stop-color="#2563EB" stop-opacity=".55"/>
            <stop offset=".42" stop-color="#38BDF8" stop-opacity=".28"/>
            <stop offset=".75" stop-color="#7DD3FC" stop-opacity=".1"/>
            <stop offset="1" stop-color="#BAE6FD" stop-opacity="0"/>
          </linearGradient>
          <filter :id="rangeId + '-soft'" filterUnits="userSpaceOnUse" x="0" y="0" :width="range.width" :height="range.height" color-interpolation-filters="sRGB">
            <feGaussianBlur stdDeviation="3.5"/>
          </filter>
        </defs>
        <path :d="range.path" :fill="`url(#${rangeId})`" :filter="`url(#${rangeId}-soft)`" />
      </svg>

      <span v-for="item in frame.entities" :key="item.id" class="runner-entity" :class="['runner-' + item.kind, { 'runner-hanging': item.hanging }]" :data-entity-id="item.id" :data-kind="item.kind" :style="{ bottom: RUNNER_GROUND_OFFSET + item.bottom + 'px', width: item.width + 'px', height: item.height + 'px', transform: `translateX(${item.x}px)` }" aria-hidden="true">
        <span v-if="item.hanging" class="runner-rope" :style="{ height: RUNNER_TRACK_HEIGHT - RUNNER_GROUND_OFFSET - item.bottom - item.height - 8 + 'px' }"></span>
        <RunnerObstacleIcon v-if="item.kind === 'barrier'" :height-class="item.heightClass" />
        <MascotDebrisIcon v-else :type="item.type" />
        <span class="runner-entity-label">{{ item.kind === 'trash' ? '+1' : item.heightClass === 'high' ? '高垃圾桶' : '垃圾桶' }}</span>
      </span>

      <MascotDebrisIcon v-for="effect in frame.effects" :key="'pull-' + effect.id" class="runner-absorbed" :type="effect.type" :style="effectStyle(effect)" />
      <span v-if="frame.feedbackFor > 0" class="runner-feedback" :class="{ 'is-point': frame.feedback === '+1' }" aria-hidden="true">{{ frame.feedback === '+1' ? '+1 吸进黑洞!' : frame.feedback }}</span>
      <span v-if="!running" class="runner-prompt" aria-hidden="true">{{ frame.status === 'over' ? '左键跳垃圾桶，右键黑洞吸缓存' : frame.status === 'paused' ? '点击继续' : '点击开始 · 左键跳垃圾桶 · 右键黑洞吸缓存' }}</span>
    </button>
  </section>
</template>

<style scoped>
.loading-runner{margin:0 0 14px;color:var(--muted);font-size:12px;line-height:1.5;user-select:none}
.runner-toolbar{display:flex;align-items:center;gap:10px;min-height:30px;margin-bottom:6px}
.runner-badge{padding:2px 10px;border-radius:999px;background:#2563eb;color:#fff;font-size:11px;font-weight:700;white-space:nowrap}
.runner-hint{flex:1;min-width:0}
.runner-score{color:#1d4ed8;font-weight:800;font-variant-numeric:tabular-nums;white-space:nowrap}
.runner-control{border:0;border-radius:8px;padding:4px 11px;background:#dbeafe;color:#1d4ed8;font:inherit;font-weight:600;cursor:pointer}
.runner-control:hover{background:#bfdbfe}
.runner-track{display:block;position:relative;overflow:hidden;width:100%;height:var(--runner-track-height);border:1.5px solid rgba(59,130,246,.24);border-radius:16px;padding:0;background:linear-gradient(180deg,#eef6ff 0%,#ffffff 72%,#eef4ff 100%);color:var(--muted);font:inherit;text-align:left;cursor:pointer;touch-action:manipulation;contain:layout paint;box-shadow:inset 0 1px 0 rgba(255,255,255,.8)}
.runner-track:focus-visible,.runner-control:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.runner-cloud{position:absolute;height:20px;border-radius:999px;background:rgba(191,219,254,.55);pointer-events:none}
.runner-character{position:absolute;left:0;bottom:var(--runner-ground-offset);pointer-events:none;will-change:transform}
.runner-suction-range{position:absolute;display:block;overflow:visible;pointer-events:none}
.runner-entity{position:absolute;left:0;display:block}.runner-entity>svg{display:block;width:100%;height:100%}.runner-trash{filter:drop-shadow(0 3px 6px rgba(37,99,235,.26))}.runner-barrier{cursor:not-allowed;filter:drop-shadow(0 2px 3px rgba(153,27,27,.18))}.runner-entity-label{position:absolute;top:-19px;left:0;right:0;text-align:center;white-space:nowrap;color:#dc2626;font-size:11px;font-weight:700}.runner-trash .runner-entity-label{color:#2563eb}
.runner-rope{position:absolute;left:50%;bottom:100%;width:2px;background:repeating-linear-gradient(135deg,#93c5fd 0 2px,#dbeafe 2px 4px);pointer-events:none}.runner-rope::before{content:"";position:absolute;top:-2px;left:-3px;width:8px;height:3px;border-radius:2px;background:#60a5fa}.runner-hanging .runner-entity-label{left:28px;right:auto;top:-1px}
.runner-absorbed{position:absolute;left:0;width:42px;height:42px;pointer-events:none;transform-origin:50% 50%}
.runner-ground{position:absolute;left:0;right:0;bottom:13px;height:8px;border-top:2.5px solid #3b82f6;background:repeating-linear-gradient(90deg,transparent 0 28px,#93c5fd 28px 31px,transparent 31px 56px);pointer-events:none}
.runner-feedback{position:absolute;left:50%;top:50%;translate:-50% -50%;padding:4px 12px;border-radius:999px;background:rgba(255,255,255,.92);color:var(--muted);pointer-events:none;white-space:nowrap;font-size:12px}.runner-feedback.is-point{left:118px;top:auto;bottom:116px;padding:0;background:none;color:#2563eb;font-size:16px;font-weight:800}
.runner-prompt{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:0 16px 42px 108px;pointer-events:none;font-size:12px;color:#475569;font-weight:600}
.loading-runner.is-compact{zoom:.8;margin:10px 0 0;font-size:15px}
.is-compact .runner-toolbar{font-size:15px;gap:10px;min-height:32px}.is-compact .runner-control{padding:4px 10px;min-height:30px}.is-compact .runner-prompt,.is-compact .runner-feedback{font-size:15px}.is-compact .runner-entity-label{font-size:14px}.is-compact .runner-feedback.is-point{font-size:20px}
@media(max-height:680px){.loading-runner.is-compact{zoom:.75}.is-compact .runner-toolbar,.is-compact .runner-prompt,.is-compact .runner-feedback{font-size:16px}.is-compact .runner-entity-label{font-size:15px}}
@media(max-height:480px){.loading-runner.is-compact{zoom:.7}.is-compact .runner-toolbar,.is-compact .runner-prompt,.is-compact .runner-feedback{font-size:18px}.is-compact .runner-entity-label{font-size:16px}}
@media(max-width:420px){.runner-toolbar{gap:6px;font-size:11px}.runner-control{padding:3px 6px}.runner-hint{line-height:1.5}.runner-prompt{padding-left:95px;font-size:11px}.runner-feedback{font-size:11px}}
</style>
