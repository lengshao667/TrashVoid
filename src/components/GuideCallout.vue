<script setup>
defineProps({
  step: { type: Number, required: true },
  total: { type: Number, default: 4 },
  title: { type: String, required: true },
  description: { type: String, required: true },
  actionLabel: { type: String, default: '' },
  arrow: { type: String, default: 'down' }
})

defineEmits(['next', 'exit'])
</script>

<template>
  <aside class="guide-callout" role="status">
    <span class="guide-progress">新手指引 {{ step }}/{{ total }}</span>
    <strong>{{ title }}</strong>
    <p>{{ description }}</p>
    <div class="guide-actions">
      <el-button v-if="actionLabel" type="primary" size="small" @click="$emit('next')">
        {{ actionLabel }}
      </el-button>
      <el-button size="small" text @click="$emit('exit')">跳过指引</el-button>
    </div>
    <span class="guide-arrow" :class="`arrow-${arrow}`" aria-hidden="true">
      {{ arrow === 'right' ? '→' : arrow === 'left' ? '←' : '↓' }}
    </span>
  </aside>
</template>

<style scoped>
.guide-callout {
  position: relative;
  margin: 12px 0 20px;
  padding: 15px 54px 15px 17px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--panel);
  color: var(--text);
}

.guide-progress {
  display: block;
  margin-bottom: 6px;
  color: var(--accent);
  font-size: 11px;
  font-weight: 600;
}

.guide-callout strong {
  display: block;
  color: var(--text);
  font-size: 16px;
}

.guide-callout p {
  margin: 6px 0 11px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.55;
}

.guide-actions {
  display: flex;
  align-items: center;
  gap: 7px;
}

.guide-arrow {
  position: absolute;
  right: 20px;
  bottom: 13px;
  color: var(--accent);
  font-size: 34px;
  font-weight: 900;
  line-height: 1;
}

.arrow-left,
.arrow-right {
  bottom: 50%;
  transform: translateY(50%);
}

</style>
