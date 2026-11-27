<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onboardingSteps } from '../data/onboarding.mjs'
import { guidePosition } from '../utils/guide-position.mjs'
const props = defineProps({ scanReady: Boolean, quickCleanAvailable: Boolean, driveAvailable: { type: Boolean, default: true } })
const emit = defineEmits(['done', 'tools-stage'])
const steps = computed(() => onboardingSteps(props))
const step = ref(0)
const skippedTools = ref(false)
const targetRect = ref(null)
const cardRect = ref({ left: 16, top: 16, width: 340 })
const card = ref(null)
const content = ref(null)
const contentOverflows = ref(false)
const current = computed(() => steps.value[step.value])
const arrow = ref(null)
const toolsIndex = computed(() => steps.value.findIndex(item => item.target === 'tools'))
function skipTools() {
  skippedTools.value = true
  step.value = steps.value.findIndex(item => item.target === 'settings')
}
function previousStep() {
  step.value = current.value.target === 'settings' && skippedTools.value ? toolsIndex.value : step.value - 1
}
function nextStep() {
  if (step.value === steps.value.length - 1) { emit('done'); return }
  if (current.value.target === 'tools') skippedTools.value = false
  step.value++
}
let previousFocus, previousOverflow, observer
function position() {
  const target = current.value.overview ? null : document.querySelector(`[data-guide="${current.value.target}"]`)
  const layout = guidePosition(target?.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, card.value?.offsetHeight || 240, current.value.overview ? 520 : 360)
  cardRect.value = layout.card
  targetRect.value = layout.highlight
  arrow.value = layout.arrow
  contentOverflows.value = Boolean(current.value.overview && content.value && content.value.scrollHeight > content.value.clientHeight + 2)
}
const highlightStyle = computed(() => targetRect.value ? Object.fromEntries(Object.entries(targetRect.value).map(([key, value]) => [key, value + 'px'])) : {})
const cardStyle = computed(() => ({ left: cardRect.value.left + 'px', top: cardRect.value.top + 'px', width: cardRect.value.width + 'px' }))
async function showStep() {
  emit('tools-stage', Boolean(current.value.tool))
  await nextTick()
  if (content.value) content.value.scrollTop = 0
  if (!current.value.overview) document.querySelector(`[data-guide="${current.value.target}"]`)?.scrollIntoView({ block: 'center', behavior: 'auto' })
  await nextTick(); position()
  card.value?.focus()
}
function keydown(event) {
  if (event.key === 'Escape') { event.preventDefault(); emit('done'); return }
  if (event.key !== 'Tab') return
  const buttons = [...card.value.querySelectorAll('button:not(:disabled)')]
  if (event.shiftKey && (document.activeElement === buttons[0] || document.activeElement === card.value)) {
    event.preventDefault(); buttons.at(-1)?.focus()
  } else if (!event.shiftKey && document.activeElement === buttons.at(-1)) {
    event.preventDefault(); buttons[0]?.focus()
  }
}
watch([step, () => props.scanReady, () => props.quickCleanAvailable, () => props.driveAvailable], showStep)
onMounted(() => {
  previousFocus = document.activeElement
  previousOverflow = document.body.style.overflow
  document.body.style.overflow = 'hidden'
  window.addEventListener('resize', position)
  window.addEventListener('scroll', position, true)
  observer = new ResizeObserver(position)
  if (card.value) observer.observe(card.value)
  const dashboard = document.querySelector('.dashboard-page')
  if (dashboard) observer.observe(dashboard)
  showStep()
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', position)
  window.removeEventListener('scroll', position, true)
  observer?.disconnect()
  document.body.style.overflow = previousOverflow
  const focus = previousFocus?.isConnected && previousFocus !== document.body ? previousFocus : document.querySelector('.workspace-brand')
  focus?.focus?.({ preventScroll: true })
})
</script>
<template>
  <Teleport to="body">
    <div class="first-guide" @keydown="keydown">
      <div class="guide-blocker" :class="{ 'without-target': !targetRect }"></div>
      <div v-if="targetRect" class="guide-highlight" :style="highlightStyle"></div>
      <svg class="guide-arrow" aria-hidden="true"><defs><marker id="guide-arrowhead" markerWidth="7" markerHeight="7" refX="5" refY="3.5" orient="auto"><path d="M0,0 L7,3.5 L0,7" fill="currentColor" /></marker></defs><line v-if="arrow" v-bind="arrow" stroke="currentColor" stroke-width="2" marker-end="url(#guide-arrowhead)" /></svg>
      <section ref="card" tabindex="-1" class="guide-card" :class="{ 'is-overview': current.overview }" :style="cardStyle" role="dialog" aria-modal="true" aria-labelledby="first-guide-title" :aria-describedby="current.routes ? 'first-guide-text first-guide-start' : 'first-guide-text'">
        <div class="guide-top"><span>新手指引 {{ step + 1 }} / {{ steps.length }}</span><button @click="$emit('done')">跳过</button></div>
        <h2 id="first-guide-title">{{ current.title }}</h2>
        <div ref="content" class="guide-content" :tabindex="current.overview ? 0 : undefined" :aria-label="current.overview ? current.title : undefined">
          <p id="first-guide-text">{{ current.text }}</p>
          <h3 v-if="current.routesTitle" id="first-guide-routes-title" class="guide-routes-title">{{ current.routesTitle }}</h3>
          <component :is="current.ordered ? 'ol' : 'ul'" v-if="current.routes" id="first-guide-start" class="guide-start-list" :class="{ 'is-ordered': current.ordered }" :aria-labelledby="current.routesTitle ? 'first-guide-routes-title' : undefined">
            <li v-for="route in current.routes" :key="route.entry"><div class="guide-route-heading"><span>{{ route.entry }}</span><strong>{{ route.goal }}</strong></div><p v-if="route.text">{{ route.text }}</p></li>
          </component>
          <p v-if="current.note" id="first-guide-note" class="guide-start-note">{{ current.note }}</p>
        </div>
        <p v-if="current.overview && contentOverflows" class="guide-scroll-hint">小窗口里可上下滚动，阅读全部建议。</p>
        <div class="guide-controls">
          <button :disabled="step === 0" @click="previousStep">上一步</button>
          <button v-if="current.target === 'tools'" @click="skipTools">跳过工具</button>
          <button class="guide-next" @click="nextStep">{{ step === steps.length - 1 ? '开始使用' : current.target === 'tools' ? '继续了解' : '下一步' }}</button>
        </div>
      </section>
    </div>
  </Teleport>
</template>
<style scoped>
.first-guide{position:fixed;inset:0;z-index:5000}.guide-blocker{position:absolute;inset:0}.guide-blocker.without-target{background:rgba(9,22,37,.45)}.guide-highlight{position:fixed;pointer-events:none;border:2px solid var(--accent);border-radius:7px;box-shadow:0 0 0 9999px rgba(9,22,37,.56)}.guide-arrow{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible;color:var(--accent)}.guide-card{position:fixed;box-sizing:border-box;max-height:calc(100dvh - 32px);overflow:auto;background:var(--panel);border:1px solid var(--line);border-radius:7px;padding:20px;color:var(--text);box-shadow:0 8px 24px #0002;outline:none}.guide-top,.guide-controls{display:flex;align-items:center;justify-content:space-between;gap:12px}.guide-top{font-size:12px;color:#60758a}h2{margin:12px 0;font-size:19px}p{font-size:13px;line-height:1.75;margin:0 0 18px}.guide-card button{border:1px solid #d5e1ed;background:white;border-radius:7px;padding:7px 11px;color:#284961;cursor:pointer;font:inherit;font-size:12px}.guide-card button:disabled{opacity:.4;cursor:default}.guide-card .guide-next{background:var(--accent);color:white;border-color:var(--accent)}.guide-card button:focus-visible{outline:3px solid var(--accent-soft);outline-offset:2px}.guide-card .guide-safety{font-size:11px;color:var(--muted);line-height:1.6;margin:0 0 14px}
.guide-card.is-overview{display:flex;flex-direction:column;overflow:hidden}.is-overview .guide-top,.is-overview h2,.is-overview .guide-safety,.is-overview .guide-controls{flex-shrink:0}.is-overview .guide-content{min-height:0;overflow:auto;overscroll-behavior:contain;margin-bottom:14px}.is-overview #first-guide-text{margin-bottom:10px}
.guide-start-list{list-style:none;margin:0;padding:0}.guide-start-list li{padding:10px 0;border-top:1px solid var(--line)}.guide-route-heading{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:3px 12px;font-size:13px;line-height:1.6}.guide-route-heading strong{font-weight:600}.guide-route-heading span{color:var(--accent);font-weight:600}.guide-start-list p{margin:5px 0 0;line-height:1.65;color:var(--muted)}.guide-card .guide-start-note{padding-top:10px;margin:0;border-top:1px solid var(--line);font-size:12px;line-height:1.65;color:var(--muted)}
.is-overview .guide-content:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.guide-routes-title{margin:14px 0 6px;font-size:13px;line-height:1.6;font-weight:600}.guide-start-list.is-ordered{list-style:decimal;padding-left:22px}.guide-start-list.is-ordered li::marker{color:var(--accent);font-size:13px;font-weight:600}
.guide-card .guide-scroll-hint{flex-shrink:0;margin:0 0 8px;color:var(--muted);font-size:11px;line-height:1.6}
</style>
