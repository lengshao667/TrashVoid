<script setup>
import { computed } from 'vue'

const props = defineProps({
  drive: { type: String, default: 'C:' },
  categories: { type: Array, required: true },
  partial: { type: Boolean, default: false }
})

const emit = defineEmits(['select', 'next', 'advanced'])

const totalGb = computed(() => props.categories.reduce((sum, c) => sum + c.sizeGb, 0))
</script>

<template>
  <main class="page overview-page">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">TV</span> TrashVoid</div>
      <el-button text class="advanced-entry" @click="$emit('advanced')">进阶模式</el-button>
    </header>

    <section class="overview-body">
      <div class="overview-head">
        <div>
          <h1>{{ drive }} 空间都去哪了</h1>
          <p class="muted">点击分类可以查看具体文件，先看懂再决定动哪里。</p>
        </div>
        <div class="total-pill">共 {{ totalGb.toFixed(1) }} GB</div>
      </div>

      <p v-if="partial" class="partial-tip">
        这是安全范围内的初步统计，部分大型目录可能被跳过；详细扫描会在后续版本继续完善。
      </p>

      <div class="category-grid">
        <article
          v-for="c in categories"
          :key="c.key"
          class="category-card"
          :class="`tone-${c.tone}`"
          role="button"
          tabindex="0"
          @click="$emit('select', c.key)"
          @keydown.enter="$emit('select', c.key)"
        >
          <div class="category-top">
            <span class="category-name">{{ c.name }}</span>
            <span v-if="c.key === 'system'" class="readonly-badge">只能看不能动</span>
          </div>
          <div class="category-size">{{ c.sizeGb }} GB</div>
          <div class="category-count">{{ c.count }} 个文件</div>
          <p class="category-note">{{ c.note }}</p>
          <div class="category-link">
            <span>查看明细</span>
            <el-icon><ArrowRight /></el-icon>
          </div>
        </article>
      </div>

      <div class="overview-actions">
        <el-button type="primary" size="large" @click="$emit('next')">查看清理清单</el-button>
      </div>
    </section>
  </main>
</template>

<style scoped>
.overview-body {
  position: relative;
  z-index: 1;
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  max-width: 960px;
  width: 100%;
  margin: 0 auto;
}

.overview-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
}

.overview-head h1 {
  margin: 0 0 8px;
  font-size: 34px;
}

.overview-head p {
  margin: 0;
}

.total-pill {
  padding: 10px 18px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: rgba(12, 24, 48, 0.82);
  color: var(--green-soft);
  font-weight: 700;
  white-space: nowrap;
}

.partial-tip {
  margin: 14px 0 -8px;
  color: var(--muted);
  font-size: 13px;
}

.category-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 14px;
  margin-top: 30px;
}

.category-card {
  padding: 22px;
  background: rgba(12, 24, 48, 0.82);
  border: 1px solid var(--line);
  border-radius: 8px;
  cursor: pointer;
  transition: border-color 0.18s ease, transform 0.18s ease;
}

.category-card:hover {
  border-color: rgba(69, 240, 168, 0.55);
  transform: translateY(-2px);
}

.category-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.category-name {
  font-size: 16px;
  font-weight: 800;
}

.readonly-badge {
  padding: 4px 8px;
  border: 1px solid rgba(255, 92, 122, 0.45);
  border-radius: 8px;
  color: var(--red);
  font-size: 12px;
}

.category-size {
  margin-top: 14px;
  font-size: 34px;
  font-weight: 800;
  letter-spacing: 0;
}

.category-count {
  margin-top: 4px;
  font-size: 13px;
  color: var(--muted);
}

.category-note {
  margin: 14px 0 0;
  font-size: 14px;
  color: var(--muted);
}

.category-link {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 14px;
  color: var(--green);
  font-size: 13px;
  font-weight: 700;
}

.overview-actions {
  margin-top: 30px;
}
</style>
