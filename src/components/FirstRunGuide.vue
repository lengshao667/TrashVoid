<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
const emit = defineEmits(['done'])
const steps = [
  { target: 'scan', title: '先从日常清理开始', text: '点击这里扫描缓存和临时文件。扫描完成后先看风险颜色和清理说明，再决定是否选择低风险项目。' },
  { target: 'drive', title: '切换要检查的磁盘', text: '用顶部“检查磁盘”的下拉框切换 C:、D: 等磁盘。切换后再扫描或查看空间，每个磁盘会分别统计。' },
  { target: 'inspect', title: '本地解释不够时，用 AI 补充', text: '拖入文件、选择文件夹，或粘贴完整路径后，先看本地用途说明；如果仍无法确定，可在结果下方开启“AI 解释”，让 AI 根据文件线索补充说明。' },
  { target: 'space', title: '查看空间和应用', text: '这里可以查看磁盘目录、应用大小和用途。进入后默认先看磁盘目录，也可以进入应用管理、查找重复文件或大文件；应用列表里的“AI 进一步识别”可继续补充用途，迁移则放在“更多”里的辅助功能。' },
  { target: 'search', title: '按名称和大小找东西', text: '搜索文件或应用，并按需要设置最小大小；填 0 就是不限制大小。搜到应用后可查看用途、位置和更多操作。' },
  { target: 'cache', title: '微信和 QQ 单独清理', text: '主页上方的“微信清理”和“QQ 清理”会打开对应应用的设置，让应用自己清理缓存；只清理缓存和临时文件，不要误删聊天记录。' },
  { target: 'more', title: '运行内存、AI 与定期清理', text: '“更多工具”里的运行内存用于查看占用较高的进程，不强制清空；设置可以开启或关闭 AI、配置模型和联网搜索，也可以设置定期清理，之后还能重新观看新手指引。' }
]
const step = ref(0)
const targetRect = ref(null)
const cardRect = ref({ left: 16, top: 16, width: 340, above: false })
const card = ref(null)
const current = computed(() => steps[step.value])
let previousFocus, previousOverflow, observer
function position() {
  const target = document.querySelector(`[data-guide="${current.value.target}"]`)
  if (!target) { targetRect.value = null; return }
  const box = target.getBoundingClientRect()
  const padding = 6, width = Math.min(360, window.innerWidth - 32)
  const height = card.value?.offsetHeight || 220
  const below = box.bottom + 26
  const above = below + height > window.innerHeight - 16 && box.top - height - 26 >= 16
  cardRect.value = {
    width, above,
    left: Math.max(16, Math.min(window.innerWidth - width - 16, box.left + box.width / 2 - width / 2)),
    top: Math.max(16, Math.min(window.innerHeight - height - 16, above ? box.top - height - 26 : below))
  }
  targetRect.value = { left: Math.max(0, box.left - padding), top: Math.max(0, box.top - padding), width: Math.min(window.innerWidth, box.width + padding * 2), height: box.height + padding * 2 }
}
const highlightStyle = computed(() => targetRect.value ? Object.fromEntries(Object.entries(targetRect.value).map(([key, value]) => [key, value + 'px'])) : {})
const cardStyle = computed(() => ({ left: cardRect.value.left + 'px', top: cardRect.value.top + 'px', width: cardRect.value.width + 'px' }))
const arrow = computed(() => {
  if (!targetRect.value) return null
  const target = targetRect.value, panel = cardRect.value
  const x = Math.max(panel.left + 20, Math.min(panel.left + panel.width - 20, target.left + target.width / 2))
  const y = panel.above ? panel.top + (card.value?.offsetHeight || 220) : panel.top
  const endY = panel.above ? target.top - 3 : target.top + target.height + 3
  return { x1: x, y1: y, x2: x, y2: endY }
})
async function showStep() {
  await nextTick()
  document.querySelector(`[data-guide="${current.value.target}"]`)?.scrollIntoView({ block: 'center', behavior: 'auto' })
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
watch(step, showStep)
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
  previousFocus?.focus?.()
})
</script>
<template>
  <Teleport to="body">
    <div class="first-guide" @keydown="keydown">
      <div class="guide-blocker"></div>
      <div v-if="targetRect" class="guide-highlight" :style="highlightStyle"></div>
      <svg class="guide-arrow" aria-hidden="true"><defs><marker id="guide-arrowhead" markerWidth="7" markerHeight="7" refX="5" refY="3.5" orient="auto"><path d="M0,0 L7,3.5 L0,7" fill="#39d6bc" /></marker></defs><line v-if="arrow" v-bind="arrow" stroke="#39d6bc" stroke-width="3" marker-end="url(#guide-arrowhead)" /></svg>
      <section ref="card" tabindex="-1" class="guide-card" :style="cardStyle" role="dialog" aria-modal="true" aria-labelledby="first-guide-title">
        <div class="guide-top"><span>新手指引 {{ step + 1 }} / {{ steps.length }}</span><button @click="$emit('done')">跳过</button></div>
        <h2 id="first-guide-title">{{ current.title }}</h2><p>{{ current.text }}</p>
        <div class="guide-controls"><button :disabled="step === 0" @click="step--">上一步</button><button class="guide-next" @click="step === steps.length - 1 ? $emit('done') : step++">{{ step === steps.length - 1 ? '开始使用' : '下一步' }}</button></div>
      </section>
    </div>
  </Teleport>
</template>
<style scoped>
.first-guide{position:fixed;inset:0;z-index:5000}.guide-blocker{position:absolute;inset:0}.guide-highlight{position:fixed;pointer-events:none;border:2px solid #39d6bc;border-radius:12px;box-shadow:0 0 0 9999px rgba(9,22,37,.56)}.guide-arrow{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible}.guide-card{position:fixed;box-sizing:border-box;background:white;border-radius:14px;padding:20px;color:#17243a;box-shadow:0 15px 45px #0003;outline:none}.guide-top,.guide-controls{display:flex;align-items:center;justify-content:space-between;gap:12px}.guide-top{font-size:12px;color:#60758a}h2{margin:12px 0;font-size:19px}p{font-size:14px;line-height:1.7;margin:0 0 18px}.guide-card button{border:1px solid #d5e1ed;background:white;border-radius:7px;padding:7px 11px;color:#284961;cursor:pointer;font:inherit;font-size:12px}.guide-card button:disabled{opacity:.4;cursor:default}.guide-card .guide-next{background:#137b77;color:white;border-color:#137b77}.guide-card button:focus-visible{outline:3px solid #65c9e2;outline-offset:2px}
</style>
