<script setup>
defineProps({ heightClass: { type: String, default: 'low' } })
</script>

<template>
  <!-- V2 Cel-Shaded Red Trash-Bin Obstacles matching Parkour2DStage -->
  <svg
    :viewBox="heightClass === 'high' ? '0 0 48 84' : '0 0 64 46'"
    preserveAspectRatio="xMidYMax meet"
    :data-height-class="heightClass"
    aria-hidden="true"
    focusable="false"
  >
    <!-- Low Obstacle: Chunky V2 Red Trash Bin -->
    <g v-if="heightClass === 'low'">
      <rect x="11" y="14" width="42" height="30" rx="6" fill="#EF4444" stroke="#1E1B18" stroke-width="3.2" stroke-linejoin="round" />
      <rect x="7" y="7" width="50" height="8" rx="4" fill="#F87171" stroke="#1E1B18" stroke-width="2.8" />
      <rect x="24" y="2" width="16" height="6" rx="3" fill="#FCA5A5" stroke="#1E1B18" stroke-width="2.4" />
      <path d="M22 21V38 M32 21V38 M42 21V38" stroke="#7F1D1D" stroke-width="3.4" stroke-linecap="round" />
    </g>

    <!-- High Obstacle: Tall Stacked Double V2 Red Trash Bins -->
    <g v-else>
      <!-- Bottom Red Bin -->
      <rect x="6" y="44" width="36" height="37" rx="6" fill="#DC2626" stroke="#1E1B18" stroke-width="3" stroke-linejoin="round" />
      <rect x="3" y="38" width="42" height="7" rx="3.5" fill="#F87171" stroke="#1E1B18" stroke-width="2.6" />
      <path d="M15 51V74 M24 51V74 M33 51V74" stroke="#7F1D1D" stroke-width="3.2" stroke-linecap="round" />
      <!-- Top Red Bin -->
      <rect x="9" y="12" width="30" height="27" rx="5" fill="#EF4444" stroke="#1E1B18" stroke-width="2.8" stroke-linejoin="round" />
      <rect x="6" y="6" width="36" height="7" rx="3.5" fill="#F87171" stroke="#1E1B18" stroke-width="2.6" />
      <rect x="18" y="2" width="12" height="5" rx="2.5" fill="#FCA5A5" stroke="#1E1B18" stroke-width="2.2" />
      <path d="M17 18V33 M24 18V33 M31 18V33" stroke="#7F1D1D" stroke-width="2.8" stroke-linecap="round" />
    </g>
  </svg>
</template>
