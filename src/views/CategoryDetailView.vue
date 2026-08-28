<script setup>
const props = defineProps({
  category: { type: Object, required: true }
})

defineEmits(['back'])

const iconMap = {
  folder: 'Folder',
  app: 'Monitor',
  media: 'VideoCamera',
  doc: 'Document',
  system: 'Cpu',
  cache: 'Files'
}

function iconFor(file) {
  return iconMap[file.type] || 'Files'
}
</script>

<template>
  <main class="page detail-page">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">TV</span> TrashVoid</div>
      <el-button text @click="$emit('back')">回到总览</el-button>
    </header>

    <section class="detail-body">
      <div class="detail-head">
        <div>
          <h1>{{ category.name }}明细</h1>
          <p class="muted">{{ category.note }}</p>
        </div>
        <div class="detail-meta">
          <span v-if="category.key === 'system'" class="locked-label">只读</span>
          <span>{{ category.sizeGb }} GB</span>
          <span>{{ category.count }} 个文件</span>
        </div>
      </div>

      <div class="file-list">
        <article v-for="file in category.files" :key="file.id" class="file-item">
          <span class="file-icon"><el-icon :size="22"><component :is="iconFor(file)" /></el-icon></span>
          <div class="file-main">
            <div class="file-title-row">
              <strong>{{ file.name }}</strong>
              <span class="file-size">{{ file.sizeGb }} GB</span>
            </div>
            <div class="file-path">{{ file.path }} · {{ file.modified }}</div>
            <p class="file-what">这是什么：{{ file.what }}</p>
            <p class="file-result">删了会怎样：{{ file.result }}</p>
          </div>
        </article>
      </div>

      <p class="detail-tip">这里只负责看清楚占空间的文件，删除操作请回到清理清单。</p>
    </section>
  </main>
</template>

<style scoped>
.detail-body {
  position: relative;
  z-index: 1;
  flex: 1;
  max-width: 860px;
  width: 100%;
  margin: 0 auto;
}

.detail-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  margin: 6px 0 20px;
}

.detail-head h1 {
  margin: 0 0 8px;
  font-size: 32px;
}

.detail-head p {
  margin: 0;
}

.detail-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  white-space: nowrap;
  color: var(--green-soft);
  font-weight: 700;
  font-size: 14px;
}

.locked-label {
  padding: 4px 8px;
  border: 1px solid rgba(255, 92, 122, 0.45);
  border-radius: 8px;
  color: var(--red);
  font-size: 12px;
}

.file-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.file-item {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 16px 18px;
  background: rgba(12, 24, 48, 0.82);
  border: 1px solid var(--line);
  border-radius: 8px;
  line-height: 1.5;
}

.file-icon {
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  border-radius: 8px;
  background: rgba(69, 240, 168, 0.1);
  border: 1px solid rgba(69, 240, 168, 0.3);
  color: var(--green);
}

.file-main {
  flex: 1;
  min-width: 0;
}

.file-title-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 14px;
  line-height: 1.35;
}

.file-title-row strong {
  font-size: 16px;
}

.file-size {
  color: var(--green-soft);
  font-weight: 700;
  white-space: nowrap;
}

.file-path {
  margin-top: 3px;
  font-size: 12px;
  color: var(--muted);
  word-break: break-all;
}

.file-what,
.file-result {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--muted);
}

.detail-tip {
  margin: 18px 0 0;
  text-align: center;
  font-size: 13px;
  color: var(--muted);
}
</style>