<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
const emit = defineEmits(['done'])
const steps = [
  { target: 'scan', title: '先看日常清理', text: '扫描缓存和临时文件。结果会说明用途，确认后可移入回收站。' },
  { target: 'drive', title: '选择磁盘', text: '在这里切换要查看的磁盘。每个磁盘的扫描结果分别显示。' },
  { target: 'inspect', title: '看懂一个文件', text: '拖入文件或粘贴路径，查看它的用途；需要更多线索时，可在结果中开启 AI 解释。' },
  { target: 'space', title: '查看空间目录', text: '完整统计后可逐级查看文件夹占用和用途。' },
  { target: 'apps', title: '管理应用', text: '打开后默认按大小排列。可在用途筛选中选择分类；点击名称或“查看”展开信息，再按需分析或卸载。' },
  { target: 'duplicates', title: '查找重复文件', text: '核对重复副本的路径，选好要保留的一份，再确认处理其他副本。' },
  { target: 'large', title: '查找大文件', text: '按大小查看文件及用途。确认个人文件不再需要后，可移入回收站；系统与应用文件会保留。' },
  { target: 'search', title: '搜索应用和文件', text: '按名称、路径和大小搜索，结果中可查看位置、用途及可用操作。' },
  { target: 'recycle', title: '查看回收站', text: '清理后的文件可在这里查看；永久清空前请核对保留时间。' },
  { target: 'settings', title: '设置 AI 与定期清理', text: '在设置中管理 AI 连接与定期清理。' },
  { target: 'more', title: '更多工具', text: '微信和 QQ 清理指引、运行内存、恢复记录与新手指引都在这里。' }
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
