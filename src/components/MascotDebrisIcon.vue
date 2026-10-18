<script setup>
defineProps({ type: { type: Number, default: 0 } })
</script>

<template>
  <svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
    <g v-if="type === 0" stroke="#3b81b2" stroke-width="2" stroke-linejoin="round"><path d="M9 4h16l7 7v25H9Z" fill="#f4fbff"/><path d="M25 4v8h7M14 18h12M14 24h12M14 30h7" fill="none"/></g>
    <g v-else-if="type === 1" stroke="#419bb4" stroke-width="2" stroke-linejoin="round"><path d="M5 10h12l4 5h14v19H5Z" fill="#bceef4"/><path d="M5 15h30"/><path d="M12 22h14M12 27h9" stroke="#fff"/></g>
    <g v-else-if="type === 2" stroke="#5a85be" stroke-width="2"><rect x="7" y="6" width="26" height="28" rx="5" fill="#a9d7fa"/><path d="M13 13h14M13 20h9M13 27h14" stroke="#f8fdff"/></g>
    <g v-else-if="type === 3" stroke="#b18e57" stroke-width="1.6" stroke-linejoin="round"><path d="m11 4 17 4 7 16-10 12-19-8-2-13Z" fill="#fff0d2"/><path d="m11 4 5 16-10 8m10-8 19 4m-19-4 9 16m-9-16 12-12" fill="none"/></g>
    <g v-else-if="type === 4" stroke="#5b9ba9" stroke-width="2"><ellipse cx="20" cy="9" rx="12" ry="4" fill="#d9f6fa"/><path d="m8 9 4 25q8 4 16 0l4-25" fill="#eefcff"/><ellipse cx="20" cy="9" rx="12" ry="4" fill="#afd9e4"/><path d="M16 17h8v10h-8Z" fill="#65d8c7" stroke="none"/></g>
    <g v-else stroke="#8584b9" stroke-width="2" stroke-linejoin="round"><path d="M7 8h24v26H7Z" fill="#e6e1ff"/><path d="M11 4h22v26" fill="none"/><path d="M12 15h14M12 21h14M12 27h8" stroke="#aca0d8"/></g>
  </svg>
</template>
