<script setup>
import mascotImage from '../assets/trashvoid-mascot.png'
import trashItemsImage from '../assets/trashvoid-trash-items.svg'

defineProps({
  size: { type: Number, default: 220 },
  eating: { type: Boolean, default: false }
})
</script>

<template>
  <div
    class="trashvoid-mascot"
    :class="{ eating }"
    :style="{ width: size + 'px', height: size + 'px', '--mascot-size': size * 0.84 + 'px' }"
  >
    <img class="trash-items-image" :src="trashItemsImage" alt="" aria-hidden="true" />
    <img class="mascot-image" :src="mascotImage" alt="TrashVoid 黑洞小人" />
  </div>
</template>

<style scoped>
.trashvoid-mascot {
  position: relative;
  display: inline-block;
  animation: bob 3.4s ease-in-out infinite;
}

.trash-items-image,
.mascot-image {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.trash-items-image {
  z-index: 1;
  transform: scale(1.04);
  pointer-events: none;
}

.mascot-image {
  z-index: 2;
  width: var(--mascot-size);
  height: var(--mascot-size);
  margin: auto;
  pointer-events: none;
  filter: drop-shadow(0 0 12px rgba(0, 221, 255, 0.28));
}

.eating .mascot-image {
  animation: munch 0.45s ease-in-out 3;
}

.eating .trash-items-image {
  animation: item-burst 0.85s ease-in forwards;
}

@keyframes bob {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-7px); }
}

@keyframes item-burst {
  to { transform: scale(1.08); opacity: .7; }
}

@keyframes munch {
  0%, 100% { transform: scale(1); }
  50% { transform: scale(.97) translateY(2px); }
}
</style>
