<script setup>
const props = defineProps({ reference: { type: Object, required: true }, name: { type: String, default: '' } })
function requestUninstall() {
  window.dispatchEvent(new CustomEvent('trashvoid-uninstall-request', { detail: { reference: props.reference, name: props.name } }))
}
</script>
<template><el-button size="small" @click="requestUninstall">卸载</el-button></template>
