<script setup>
import { computed, onMounted } from 'vue'
import GuideCallout from '../components/GuideCallout.vue'

const props = defineProps({
  drive: { type: String, default: 'C:' },
  categories: { type: Array, required: true },
  partial: { type: Boolean, default: false },
  cached: { type: Boolean, default: false },
  cachedAt: { type: String, default: null },
  stale: { type: Boolean, default: false },
  guideActive: { type: Boolean, default: false },
  guideStep: { type: String, default: 'overview' }
})

const emit = defineEmits(['select', 'next', 'advanced', 'home', 'rescan', 'guide-next', 'guide-exit'])

const totalGb = computed(() => props.categories.reduce((sum, c) => sum + c.sizeGb, 0))

const categoryMeta = {
  system: {
    name: '系统',
    eyebrow: 'Windows 与系统组件',
    badge: '只读保护',
    icon: 'Monitor'
  },
  apps: {
    name: '软件',
    eyebrow: '桌面快捷方式与下载的便携程序',
    badge: '按可直接使用识别',
    icon: 'Grid'
  },
  files: {
    name: '文件夹',
    eyebrow: '下载、文档、图片与视频',
    badge: '需要你确认',
    icon: 'FolderOpened'
  },
  junk: {
    name: '临时文件',
    eyebrow: '经过安全规则确认的缓存与临时内容',
    badge: '规则确认后清理',
    icon: 'Delete'
  }
}

const displayCategories = computed(() => props.categories.map((category) => ({
  ...category,
  ...(categoryMeta[category.key] || {})
})))

function formatGb(value) {
  return Number(value || 0).toFixed(2)
}

function formatSavedAt(value) {
  if (!value) return '本次结果已保存，下次打开可直接查看。'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '本次结果已保存，下次打开可直接查看。'
  return `保存于 ${date.toLocaleString('zh-CN', { hour12: false })}`
}

function goToCleanup() {
  if (props.guideActive) emit('guide-next', 'cleanup')
  emit('next')
}

onMounted(() => {
  window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
})
</script>

<template>
  <main class="page overview-page">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">TV</span> TrashVoid</div>
      <div class="topbar-actions">
        <el-button text class="advanced-entry" @click="$emit('advanced')">进阶模式</el-button>
        <el-button text @click="$emit('home')">返回主页</el-button>
      </div>
    </header>

    <section class="overview-body">
      <div class="overview-head">
        <div>
          <span class="page-kicker">扫描结果</span>
          <h1>{{ drive }} 磁盘空间分类</h1>
          <p class="muted">先分清系统、软件、文件夹和临时文件，再决定清理什么。</p>
        </div>
        <div class="total-card">
          <span>本次已统计</span>
          <strong>{{ totalGb.toFixed(1) }} <small>GB</small></strong>
          <em>共 4 类磁盘内容</em>
        </div>
      </div>

      <div class="scan-cache-banner" :class="{ stale }">
        <div>
          <strong>{{ stale ? '磁盘空间可能已变化' : cached ? '已加载上次扫描结果' : '本次扫描结果已保存' }}</strong>
          <span>{{ formatSavedAt(cachedAt) }}{{ stale ? '，建议重新扫描后再清理。' : '' }}</span>
        </div>
        <el-button size="small" @click="emit('rescan')">重新扫描更新</el-button>
      </div>

      <GuideCallout
        v-if="guideActive && guideStep === 'overview'"
        :step="3"
        title="先看懂扫描结果，再决定清理"
        description="四张卡片分别是系统、可直接使用的软件、个人文件夹和临时文件。系统内容只读保护；下一步只会列出可处理项目。"
        action-label="下一步：查看清理清单"
        @next="goToCleanup"
        @exit="$emit('guide-exit')"
      />

      <p v-if="partial" class="partial-tip">
        当前为安全范围内的统计结果，少数受保护或超时目录可能未计入。
      </p>

      <div class="category-heading">
        <div>
          <h2>空间分类</h2>
          <p>点击任一分类，查看其中的文件大小与所在位置。</p>
        </div>
        <span class="category-guide"><i></i> 颜色代表不同内容类型</span>
      </div>

      <div class="category-grid">
        <article
          v-for="c in displayCategories"
          :key="c.key"
          class="category-card"
          :class="`category-${c.key}`"
          role="button"
          tabindex="0"
          @click="$emit('select', c.key)"
          @keydown.enter="$emit('select', c.key)"
          @keydown.space.prevent="$emit('select', c.key)"
        >
          <div class="category-top">
            <span class="category-icon"><el-icon><component :is="c.icon" /></el-icon></span>
            <div class="category-title">
              <span class="category-name">{{ c.name }}</span>
              <span class="category-eyebrow">{{ c.eyebrow }}</span>
            </div>
            <span class="category-arrow"><el-icon><ArrowRight /></el-icon></span>
          </div>

          <div class="category-main">
            <div class="category-size">{{ formatGb(c.sizeGb) }} <small>GB</small></div>
            <span class="category-badge">{{ c.badge }}</span>
          </div>

          <div class="category-bottom">
            <span>{{ c.count.toLocaleString() }} {{ c.key === 'apps' ? '个软件' : '个文件' }}</span>
            <span>查看明细</span>
          </div>
        </article>
      </div>

      <div class="overview-actions">
        <div>
          <strong>准备好开始清理了吗？</strong>
          <span>下一步只会列出可处理内容，不会自动删除。</span>
        </div>
        <el-button type="primary" size="large" @click="goToCleanup">
          查看可清理内容
          <el-icon class="el-icon--right"><ArrowRight /></el-icon>
        </el-button>
      </div>
    </section>
  </main>
</template>

<style scoped>
.overview-page {
  overflow-y: auto;
}

.overview-body {
  position: relative;
  z-index: 1;
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  max-width: 1040px;
  width: 100%;
  margin: 0 auto;
  padding: 18px 0 30px;
}

.overview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 28px;
}

.overview-head h1 {
  margin: 5px 0 8px;
  font-size: 36px;
  line-height: 1.18;
  letter-spacing: -1px;
}

.overview-head p {
  margin: 0;
  font-size: 14px;
}

.page-kicker {
  color: var(--green);
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 2px;
}

.total-card {
  min-width: 210px;
  padding: 16px 18px;
  border: 1px solid rgba(69, 240, 168, 0.34);
  border-radius: 14px;
  background: linear-gradient(135deg, rgba(18, 43, 66, 0.96), rgba(10, 25, 48, 0.92));
  box-shadow: 0 14px 36px rgba(1, 10, 24, 0.28);
  text-align: right;
  white-space: nowrap;
}

.total-card span,
.total-card em {
  display: block;
  color: var(--muted);
  font-size: 12px;
  font-style: normal;
}

.total-card strong {
  display: block;
  margin: 4px 0 3px;
  color: var(--green-soft);
  font-size: 27px;
  line-height: 1;
}

.total-card small {
  font-size: 13px;
}

.partial-tip {
  margin: 14px 0 0;
  padding: 9px 12px;
  border-left: 3px solid var(--amber);
  border-radius: 0 8px 8px 0;
  background: rgba(255, 194, 75, 0.08);
  color: #c9b784;
  font-size: 13px;
}

.scan-cache-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  margin-top: 16px;
  padding: 11px 13px;
  border: 1px solid rgba(69, 240, 168, 0.24);
  border-radius: 10px;
  background: rgba(69, 240, 168, 0.06);
}

.scan-cache-banner.stale {
  border-color: rgba(255, 194, 75, 0.45);
  background: rgba(255, 194, 75, 0.07);
}

.scan-cache-banner div {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.scan-cache-banner strong {
  color: var(--green-soft);
  font-size: 13px;
}

.scan-cache-banner.stale strong {
  color: #f5c46b;
}

.scan-cache-banner span {
  color: var(--muted);
  font-size: 12px;
}

.category-heading {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  margin-top: 26px;
}

.category-heading h2 {
  margin: 0 0 4px;
  font-size: 18px;
}

.category-heading p {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
}

.category-guide {
  color: var(--muted);
  font-size: 12px;
}

.category-guide i {
  display: inline-block;
  width: 7px;
  height: 7px;
  margin-right: 4px;
  border-radius: 50%;
  background: var(--green);
  box-shadow: 0 0 10px rgba(69, 240, 168, 0.75);
}

.category-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 14px;
  margin-top: 12px;
}

.category-card {
  --category-accent: var(--green);
  position: relative;
  min-height: 166px;
  padding: 18px 20px 15px;
  overflow: hidden;
  background:
    radial-gradient(circle at 100% 0, color-mix(in srgb, var(--category-accent) 13%, transparent), transparent 42%),
    linear-gradient(145deg, rgba(14, 29, 56, 0.96), rgba(9, 21, 43, 0.96));
  border: 1px solid color-mix(in srgb, var(--category-accent) 30%, transparent);
  border-radius: 14px;
  color: var(--text);
  cursor: pointer;
  box-shadow: 0 12px 28px rgba(1, 8, 22, 0.2);
  transition: border-color 0.18s ease, transform 0.18s ease, box-shadow 0.18s ease;
}

.category-card:hover {
  border-color: color-mix(in srgb, var(--category-accent) 70%, transparent);
  transform: translateY(-3px);
  box-shadow: 0 16px 34px rgba(1, 8, 22, 0.34);
}

.category-card:focus-visible {
  outline: 2px solid var(--category-accent);
  outline-offset: 3px;
}

.category-system {
  --category-accent: var(--red);
}

.category-apps {
  --category-accent: var(--amber);
}

.category-files {
  --category-accent: var(--blue);
}

.category-junk {
  --category-accent: var(--green);
}

.category-top {
  display: flex;
  align-items: center;
  gap: 11px;
}

.category-icon {
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  border: 1px solid color-mix(in srgb, var(--category-accent) 42%, transparent);
  border-radius: 11px;
  background: color-mix(in srgb, var(--category-accent) 11%, transparent);
  color: var(--category-accent);
  font-size: 20px;
}

.category-title {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 3px;
}

.category-name {
  font-size: 17px;
  font-weight: 800;
}

.category-eyebrow {
  overflow: hidden;
  color: var(--muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.category-arrow {
  color: color-mix(in srgb, var(--category-accent) 82%, white);
  opacity: 0.75;
  transition: transform 0.18s ease;
}

.category-card:hover .category-arrow {
  transform: translateX(3px);
}

.category-main {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-top: 18px;
}

.category-size {
  color: color-mix(in srgb, var(--category-accent) 74%, white);
  font-size: 30px;
  font-weight: 800;
  line-height: 1;
}

.category-size small {
  font-size: 13px;
}

.category-badge {
  padding: 5px 8px;
  border: 1px solid color-mix(in srgb, var(--category-accent) 34%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--category-accent) 8%, transparent);
  color: color-mix(in srgb, var(--category-accent) 76%, white);
  font-size: 11px;
  white-space: nowrap;
}

.category-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 14px;
  padding-top: 11px;
  border-top: 1px solid rgba(143, 167, 198, 0.13);
  color: var(--muted);
  font-size: 12px;
}

.category-bottom span:last-child {
  color: color-mix(in srgb, var(--category-accent) 74%, white);
  font-weight: 700;
}

.overview-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  margin-top: 18px;
  padding: 16px 18px;
  border: 1px solid rgba(143, 167, 198, 0.16);
  border-radius: 12px;
  background: rgba(9, 21, 43, 0.72);
}

.overview-actions div {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.overview-actions strong {
  color: var(--green-soft);
  font-size: 14px;
}

.overview-actions span {
  color: var(--muted);
  font-size: 12px;
}

@media (max-width: 760px) {
  .overview-head,
  .overview-actions {
    align-items: stretch;
    flex-direction: column;
  }

  .total-card {
    text-align: left;
  }

  .category-grid {
    grid-template-columns: 1fr;
  }
}
</style>
