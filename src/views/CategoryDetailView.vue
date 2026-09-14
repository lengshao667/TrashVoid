<script setup>
const props = defineProps({
  category: { type: Object, required: true }
})

defineEmits(['back', 'home'])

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

function explanationSourceLabel(file) {
  if (file.ruleSource) return '成熟安全规则'
  if (file.explanationSource === 'local-rule') return '本地名称推理'
  if (file.explanationSource === 'directory-rule') return '目录规则'
  if (file.explanationSource === 'software-definition') return '软件界定'
  return '暂未识别'
}

function confidencePercent(file) {
  return Math.round(Number(file.explanationConfidence || 0) * 100)
}

function sizeLabel(file) {
  if (file.sizeUnknown) return '大小未知'
  const bytes = file.bytes != null
    ? Math.max(0, Number(file.bytes) || 0)
    : Math.max(0, Number(file.sizeGb) || 0) * 1024 ** 3
  const prefix = file.sizePartial ? '约 ' : ''
  const suffix = file.sizeScope === 'shortcut-directory' ? '（软件文件夹）' : ''
  if (bytes >= 1024 ** 3) return `${prefix}${Number(file.sizeGb).toFixed(2)} GB${suffix}`
  if (bytes >= 1024 ** 2) return `${prefix}${(bytes / 1024 ** 2).toFixed(1)} MB${suffix}`
  if (bytes >= 1024) return `${prefix}${(bytes / 1024).toFixed(1)} KB${suffix}`
  return `${prefix}${Math.round(bytes)} B${suffix}`
}

function plainSummaryFor(file) {
  if (file.plainSummary) return file.plainSummary
  const what = String(file.what || '一个暂时无法确认来源的文件').replace(/[。；;，,\s]+$/u, '')
  const lead = what.startsWith('这是') ? what : `这是${what}`
  if (file.risk === 'safe') return `${lead}，建议删除；如果相关软件正在使用它，先关闭软件。`
  if (file.risk === 'forbidden') return `${lead}，不建议删除，否则可能影响电脑正常使用。`
  return `${lead}，不建议直接删除，先确认它是否还需要。`
}
</script>

<template>
  <main class="page detail-page">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">TV</span> TrashVoid</div>
      <div class="topbar-actions">
        <el-button text @click="$emit('back')">回到总览</el-button>
        <el-button text @click="$emit('home')">返回主页</el-button>
      </div>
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
          <span>{{ category.count }} {{ category.key === 'apps' ? '个软件' : '个文件' }}</span>
        </div>
      </div>

      <div class="file-list">
        <article v-for="file in category.files" :key="file.id" class="file-item">
          <span class="file-icon"><el-icon :size="22"><component :is="iconFor(file)" /></el-icon></span>
          <div class="file-main">
            <div class="file-title-row">
              <div class="file-name-group">
                <strong>{{ file.name }}</strong>
                <span v-if="file.softwareSourceLabel" class="software-source">{{ file.softwareSourceLabel }}</span>
              </div>
              <span class="file-size">{{ sizeLabel(file) }}</span>
            </div>
            <div class="file-path">{{ file.path }} · {{ file.modified }}</div>
            <p class="file-summary">{{ plainSummaryFor(file) }}</p>
            <div v-if="file.explanationSource" class="explanation-meta">
              <span class="explanation-source" :class="`source-${file.explanationSource}`">
                {{ explanationSourceLabel(file) }} · 可信度 {{ confidencePercent(file) }}%
              </span>
              <span v-if="file.explanationEvidence?.length" class="explanation-evidence">
                推理依据：{{ file.explanationEvidence.join('、') }}
              </span>
              <span v-if="file.ruleSource" class="explanation-evidence">
                判断依据：{{ file.ruleLabel }} · {{ file.ruleSource }}
              </span>
            </div>
          </div>
        </article>
      </div>

      <p class="detail-tip">
        {{ category.key === 'apps'
          ? '这里只显示符合软件定义的项目；桌面软件建议通过卸载设置移除，便携程序先检查同目录数据。'
          : '这里只负责看清楚占空间的文件，删除操作请回到清理清单。' }}
      </p>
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

.file-name-group {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.software-source {
  padding: 2px 7px;
  border: 1px solid rgba(255, 194, 75, 0.38);
  border-radius: 999px;
  background: rgba(255, 194, 75, 0.09);
  color: var(--amber);
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;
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

.file-summary {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--muted);
}

.explanation-meta {
  display: flex;
  align-items: center;
  gap: 8px 12px;
  flex-wrap: wrap;
  margin-top: 9px;
  font-size: 11px;
}

.explanation-source {
  padding: 3px 7px;
  border: 1px solid rgba(98, 167, 255, 0.34);
  border-radius: 999px;
  background: rgba(98, 167, 255, 0.08);
  color: #9bc4ff;
}

.explanation-source.source-local-rule {
  border-color: rgba(69, 240, 168, 0.34);
  background: rgba(69, 240, 168, 0.08);
  color: var(--green-soft);
}

.explanation-source.source-unknown {
  border-color: rgba(255, 194, 75, 0.34);
  background: rgba(255, 194, 75, 0.08);
  color: var(--amber);
}

.explanation-source.source-software-definition {
  border-color: rgba(255, 194, 75, 0.34);
  background: rgba(255, 194, 75, 0.08);
  color: var(--amber);
}

.explanation-evidence {
  color: var(--muted);
}

.detail-tip {
  margin: 18px 0 0;
  text-align: center;
  font-size: 13px;
  color: var(--muted);
}
</style>
