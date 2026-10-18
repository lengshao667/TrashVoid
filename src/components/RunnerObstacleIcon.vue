<script setup>
defineProps({ heightClass: { type: String, default: 'low' } })
</script>

<template>
  <svg :viewBox="heightClass === 'high' ? '0 0 48 84' : '0 0 80 44'" preserveAspectRatio="none" :data-height-class="heightClass" aria-hidden="true" focusable="false">
    <g v-if="heightClass === 'low'" stroke="#a77129" stroke-width="1.5" stroke-linejoin="round">
      <path d="M4 10 15 4H76V36L65 43H4Z" fill="#d99a42"/><path d="M4 10H65V43H4Z" fill="#f1ba64"/><path d="m65 10 11-6M65 10V43" fill="none"/><path d="M10 16H59V34H10Z" fill="#fff4d9"/>
      <path d="m12 16 7 0-6 18H6m20-18h7l-6 18h-7m20-18h7l-6 18h-7m20-18h7l-6 18h-7" fill="#a77129" stroke="none"/>
    </g>
    <g v-else stroke="#a77129" stroke-width="2" stroke-linejoin="round">
      <path d="M5 3H39L43 11V79L38 83H5Z" fill="#d99a42"/><path d="M5 3H35V83H5Z" fill="#f1ba64"/><path d="M35 3V83M35 3l8 8" fill="none"/><path d="M10 11H30V73H10Z" fill="#fff4d9"/>
      <path d="m10 28 20-12v10L10 38Zm0 22 20-12v10L10 60Zm0 22 20-12v10L10 80Z" fill="#a77129" stroke="none"/>
    </g>
  </svg>
</template>
