<script setup>
import { computed } from 'vue'
import mascotImage from '../assets/trashvoid-mascot-pearl.jpg'
import bagImage from '../assets/trashvoid-bag-state.jpg'
import shieldImage from '../assets/trashvoid-shield-state.jpg'
import trashItemsImage from '../assets/trashvoid-trash-items.svg'

const props = defineProps({
  size: { type: Number, default: 220 },
  state: { type: String, default: 'idle' },
  eating: { type: Boolean, default: false }
})

const visualState = computed(() => (props.eating ? 'cleaning' : props.state))
const propAsset = computed(() => {
  if (visualState.value === 'ready' || visualState.value === 'success') {
    return { key: 'bag', src: bagImage, alt: '装好垃圾的袋子' }
  }
  if (visualState.value === 'protected') {
    return { key: 'shield', src: shieldImage, alt: '安全保护盾牌' }
  }
  return null
})
</script>

<template>
  <div
    class="trashvoid-mascot"
    :class="`is-${visualState}`"
    :style="{ width: size + 'px', height: size + 'px' }"
  >
    <img
      v-if="visualState === 'scanning' || visualState === 'cleaning'"
      class="trash-items-image"
      :src="trashItemsImage"
      alt=""
      aria-hidden="true"
    />
    <img class="mascot-image" :src="mascotImage" alt="TrashVoid 白色黑洞小人" />
    <Transition name="prop-swap" mode="out-in">
      <img
        v-if="propAsset"
        :key="propAsset.key"
        class="state-prop"
        :class="`prop-${propAsset.key}`"
        :src="propAsset.src"
        :alt="propAsset.alt"
      />
    </Transition>
    <img
      v-if="propAsset"
      class="grip-hand"
      :src="mascotImage"
      alt=""
      aria-hidden="true"
    />
  </div>
</template>

<style scoped>
.trashvoid-mascot {
  position: relative;
  display: inline-block;
  isolation: isolate;
  animation: mascot-breathe 3.8s ease-in-out infinite;
}

.trashvoid-mascot::after {
  content: "";
  position: absolute;
  inset: 16% 13% 10%;
  z-index: -1;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(89, 205, 255, 0.2), rgba(89, 205, 255, 0) 68%);
  filter: blur(14px);
}

.trash-items-image,
.mascot-image,
.state-prop,
.grip-hand {
  position: absolute;
  object-fit: contain;
  pointer-events: none;
  user-select: none;
}

.trash-items-image {
  inset: -14%;
  z-index: 1;
  width: 128%;
  height: 128%;
  opacity: 0.78;
}

.mascot-image {
  inset: 7%;
  z-index: 2;
  width: 86%;
  height: 86%;
  border-radius: 42%;
  filter: drop-shadow(0 18px 28px rgba(65, 123, 180, 0.16));
}

.is-cleaning .trash-items-image {
  animation: debris-pulse 1.1s ease-in-out infinite;
}

.is-scanning .mascot-image {
  animation: scan-focus 1.8s ease-in-out infinite;
}

.is-cleaning .mascot-image {
  animation: swallow 0.72s ease-in-out infinite;
}

.state-prop {
  z-index: 3;
  border-radius: 34%;
  mix-blend-mode: multiply;
  filter: drop-shadow(0 12px 20px rgba(67, 131, 190, 0.18));
}

.prop-bag {
  top: 39%;
  right: 4%;
  z-index: 5;
  width: 39%;
  height: 39%;
  transform: rotate(-8deg);
  transform-origin: 50% 14%;
}

.prop-shield {
  top: 34%;
  right: -18%;
  width: 42%;
  height: 42%;
  transform: rotate(-7deg);
  transform-origin: 30% 25%;
}

.grip-hand {
  inset: 7%;
  z-index: 4;
  width: 86%;
  height: 86%;
  border-radius: 42%;
  clip-path: ellipse(14% 16% at 82% 38%);
}

.prop-swap-enter-active,
.prop-swap-leave-active {
  transition: opacity 0.26s ease, transform 0.34s cubic-bezier(.2, .8, .2, 1);
}

.prop-swap-enter-from {
  opacity: 0;
  transform: translateY(18px) scale(0.72);
}

.prop-swap-leave-to {
  opacity: 0;
  transform: translateY(24px) scale(0.62);
}

@keyframes mascot-breathe {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-5px); }
}

@keyframes scan-focus {
  0%, 100% { transform: scale(1); }
  50% { transform: scale(1.018); }
}

@keyframes swallow {
  0%, 100% { transform: scale(1); }
  48% { transform: scale(0.965) translateY(2px); }
}

@keyframes debris-pulse {
  0%, 100% { opacity: 0.66; }
  50% { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  .trashvoid-mascot,
  .is-scanning .mascot-image,
  .is-cleaning .mascot-image,
  .is-cleaning .trash-items-image {
    animation: none;
  }
}
</style>
