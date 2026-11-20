<script setup>
import FileInspector from '../components/FileInspector.vue'

defineProps({ disabled: Boolean })
defineEmits(['changed', 'started'])
</script>

<template>
  <main class="identify-page workspace-page">
    <header class="workspace-heading identify-heading">
      <h1>文件识别</h1>
    </header>
    <section class="workspace-panel identify-panel">
      <FileInspector workspace :disabled="disabled" @changed="$emit('changed')" @started="$emit('started')" />
    </section>
  </main>
</template>

<style scoped>
.identify-page {
  background: var(--bg);
  container-type: inline-size;
}

.identify-heading {
  margin-bottom: 12px;
}

.identify-intro {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
}

.identify-panel {
  min-width: 0;
  padding: 18px 22px;
}

.identify-panel :deep(.file-inspector) {
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.identify-panel :deep(.inspector-heading h2) {
  font-size: 18px;
  line-height: 1.5;
}

.identify-panel :deep(.inspector-entry) {
  margin-top: 0;
}

@container (max-width: 650px) {
  .identify-panel { padding: 18px; }
}
</style>

<style scoped>
.identify-page.workspace-page{height:100dvh;min-height:0;padding-bottom:16px;overflow:hidden}.identify-panel{min-height:0;height:100%;max-width:none;margin:0;padding:0;overflow:auto}.identify-panel :deep(.file-inspector){flex:1}.identify-heading{margin-bottom:24px}
@container(max-width:720px){.identify-panel :deep(.workspace-mode.has-result){display:block;height:100%;overflow:auto}.identify-panel :deep(.inspector-entry){padding:12px 0 24px}.identify-panel :deep(.has-result .inspector-visual){gap:10px;margin-bottom:18px}.identify-panel :deep(.has-result .inspector-document){width:65px;height:80px}.identify-panel :deep(.has-result .inspector-document .el-icon){font-size:34px}.identify-panel :deep(.inspector-result){height:auto;max-height:none;padding:22px 0;border-left:0;border-top:1px solid var(--line)}}
</style>
