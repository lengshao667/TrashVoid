<script setup>
defineProps({ type: { type: Number, default: 0 } })
</script>

<template>
  <!-- V2 Cel-Shaded Cache Chips & Glowing Orb Collectibles matching Parkour2DStage -->
  <svg viewBox="0 0 44 44" aria-hidden="true" focusable="false">
    <!-- Type 0: TMP Blue Cache Chip -->
    <g v-if="type === 0">
      <rect x="3" y="10" width="38" height="24" rx="8" fill="#2563EB" stroke="#1E293B" stroke-width="2.4" />
      <rect x="6" y="13" width="32" height="6" rx="3" fill="#60A5FA" opacity="0.45" />
      <text x="22" y="26.5" text-anchor="middle" fill="#FFFFFF" font-size="11.5" font-weight="900" font-family="ui-monospace, Consolas, monospace">TMP</text>
    </g>
    <!-- Type 1: Cyan Folder Cache -->
    <g v-else-if="type === 1">
      <rect x="3" y="10" width="38" height="24" rx="8" fill="#0EA5E9" stroke="#1E293B" stroke-width="2.4" />
      <rect x="6" y="13" width="32" height="6" rx="3" fill="#BAE6FD" opacity="0.45" />
      <text x="22" y="26.5" text-anchor="middle" fill="#FFFFFF" font-size="10.5" font-weight="900" font-family="ui-monospace, Consolas, monospace">BAK</text>
    </g>
    <!-- Type 2: Indigo Log Chip -->
    <g v-else-if="type === 2">
      <rect x="3" y="10" width="38" height="24" rx="8" fill="#4F46E5" stroke="#1E293B" stroke-width="2.4" />
      <rect x="6" y="13" width="32" height="6" rx="3" fill="#A5B4FC" opacity="0.45" />
      <text x="22" y="26.5" text-anchor="middle" fill="#FFFFFF" font-size="11.5" font-weight="900" font-family="ui-monospace, Consolas, monospace">LOG</text>
    </g>
    <!-- Type 3: Crumpled White Paper Ball -->
    <g v-else-if="type === 3">
      <path d="M13 6 L29 8 L37 21 L28 36 L11 33 L6 18 Z" fill="#FFFFFF" stroke="#1E293B" stroke-width="2.5" stroke-linejoin="round" />
      <path d="M14 14 L24 22 L15 28 M24 22 L32 16" fill="none" stroke="#64748B" stroke-width="2.2" stroke-linecap="round" />
    </g>
    <!-- Type 4: Emerald Cache Orb -->
    <g v-else-if="type === 4">
      <rect x="3" y="10" width="38" height="24" rx="8" fill="#0D9488" stroke="#1E293B" stroke-width="2.4" />
      <rect x="6" y="13" width="32" height="6" rx="3" fill="#99F6E4" opacity="0.45" />
      <text x="22" y="26.5" text-anchor="middle" fill="#FFFFFF" font-size="11" font-weight="900" font-family="ui-monospace, Consolas, monospace">OLD</text>
    </g>
    <!-- Type 5: Sky-Blue ZIP Cache Chip -->
    <g v-else>
      <rect x="3" y="10" width="38" height="24" rx="8" fill="#0284C7" stroke="#1E293B" stroke-width="2.4" />
      <rect x="6" y="13" width="32" height="6" rx="3" fill="#7DD3FC" opacity="0.45" />
      <text x="22" y="26.5" text-anchor="middle" fill="#FFFFFF" font-size="11.5" font-weight="900" font-family="ui-monospace, Consolas, monospace">ZIP</text>
    </g>
  </svg>
</template>
