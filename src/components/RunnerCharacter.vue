<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import Mascot2DVector from './Mascot2DVector.vue'

const props = defineProps({
  pose: { type: String, default: 'idle' },
  distance: { type: Number, default: 0 },
  height: { type: Number, default: 0 },
  sucking: Boolean,
  suctionProgress: { type: Number, default: 0 }
})

const reduced = ref(false)
let media

const shadowScale = computed(() => Math.max(0.35, 1 - props.height / 210))
const rowName = computed(() => {
  if (props.reduced) return 'idle'
  if (props.pose === 'takeoff' || props.pose === 'rising' || props.pose === 'falling' || props.pose === 'landing') return 'jump'
  if (props.sucking) return 'suction'
  return props.pose === 'running' ? 'run' : 'idle'
})
const frameIndex = computed(() => {
  if (props.reduced) return 0
  if (rowName.value === 'run') return Math.floor(props.distance / 18) % 8
  if (rowName.value === 'suction') return Math.min(3, Math.floor(props.suctionProgress * 4))
  return 0
})

function motion(event) {
  reduced.value = event.matches
}

onMounted(() => {
  media = matchMedia('(prefers-reduced-motion: reduce)')
  motion(media)
  media.addEventListener('change', motion)
})

onBeforeUnmount(() => {
  media?.removeEventListener('change', motion)
})
</script>

<template>
  <span
    class="runner-rig"
    :data-pose="pose"
    :data-row="rowName"
    :data-frame="frameIndex"
    :data-sucking="sucking"
    data-variant="v2-dumpling"
    data-ready="true"
    aria-hidden="true"
  >
    <span
      class="runner-shadow"
      :style="{ transform: `translateY(${height}px) scale(${shadowScale})` }"
    ></span>
    <span class="runner-body-wrap">
      <Mascot2DVector
        :size="96"
        mode="runner"
        :headband="true"
        :runner-pose="pose"
        :runner-distance="distance"
        :runner-sucking="sucking"
        :reduced="reduced"
      />
    </span>
  </span>
</template>

<style scoped>
.runner-rig {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  overflow: visible;
}
.runner-body-wrap {
  position: relative;
  z-index: 2;
  display: grid;
  place-items: end center;
  width: 100%;
  height: 100%;
}
.runner-shadow {
  position: absolute;
  left: 16%;
  right: 16%;
  bottom: -4px;
  height: 10px;
  border-radius: 50%;
  background: rgba(20, 70, 200, 0.24);
  filter: blur(3px);
  z-index: 1;
  pointer-events: none;
}
</style>
