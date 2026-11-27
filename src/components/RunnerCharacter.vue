<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import spriteSheet from '../assets/pearl-runner/sprite-sheet-alpha.png'
import manifest from '../assets/pearl-runner/manifest.json'
import { runnerSpriteFrame } from '../utils/runner-sprite.mjs'

const props = defineProps({ pose: { type: String, default: 'idle' }, distance: { type: Number, default: 0 }, height: { type: Number, default: 0 }, sucking: Boolean, suctionProgress: { type: Number, default: 0 } })
const canvas = ref(null), reduced = ref(false), failed = ref(false), ready = ref(false)
let media, picture, mounted = false
const frame = computed(() => runnerSpriteFrame(manifest, { ...props, reduced: reduced.value }))

function draw() {
  if (!mounted || !ready.value || !canvas.value || !picture) return
  const { rect } = frame.value
  if (canvas.value.width !== rect.w || canvas.value.height !== rect.h) {
    canvas.value.width = rect.w
    canvas.value.height = rect.h
  }
  const ctx = canvas.value.getContext('2d')
  if (!ctx) { failed.value = true; return }
  ctx.clearRect(0, 0, rect.w, rect.h)
  ctx.drawImage(picture, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h)
}

function motion(event) { reduced.value = event.matches; draw() }
watch(frame, draw, { flush: 'post' })

onMounted(() => {
  mounted = true
  media = matchMedia('(prefers-reduced-motion: reduce)'); motion(media); media.addEventListener('change', motion)
  picture = new Image()
  picture.onload = () => {
    if (!mounted) return
    if (picture.naturalWidth !== manifest.frame_layout.sheetWidth || picture.naturalHeight !== manifest.frame_layout.sheetHeight) {
      failed.value = true
      return
    }
    ready.value = true
    draw()
  }
  picture.onerror = () => { if (mounted) failed.value = true }
  picture.src = spriteSheet
})

onBeforeUnmount(() => {
  mounted = false
  media?.removeEventListener('change', motion)
  if (picture) { picture.onload = null; picture.onerror = null }
})
</script>

<template>
  <span class="runner-rig" :data-pose="pose" :data-row="frame.row" :data-frame="frame.index" :data-ready="ready && !failed" aria-hidden="true">
    <canvas v-if="!failed" ref="canvas" width="256" height="208"></canvas>
    <span v-else class="runner-image-error">小人图片未加载</span>
  </span>
</template>

<style scoped>
.runner-rig{display:block;width:100%;height:100%}.runner-rig canvas{display:block;width:100%;height:100%;object-fit:contain;object-position:center bottom}.runner-image-error{display:block;color:var(--muted);font-size:11px;text-align:center;padding-top:28px}
</style>
