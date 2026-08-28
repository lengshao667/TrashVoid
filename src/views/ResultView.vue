<script setup>
import { computed } from 'vue'
import { ElMessage } from 'element-plus'
import TrashVoidMascot from '../components/TrashVoidMascot.vue'

const props = defineProps({
  freedBytes: { type: Number, default: 0 },
  count: { type: Number, default: 0 },
  failed: { type: Number, default: 0 }
})

const emit = defineEmits(['again', 'advanced', 'home'])

const freedGb = computed(() => (props.freedBytes / (1024 * 1024 * 1024)).toFixed(1))

function openRecycleBin() {
  if (window.trashVoidAPI?.openRecycleBin) {
    window.trashVoidAPI.openRecycleBin()
  } else {
    ElMessage.info('桌面版会直接打开系统回收站，浏览器预览中请手动打开。')
  }
}
</script>

<template>
  <main class="page result-page">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">TV</span> TrashVoid</div>
      <el-button text @click="$emit('home')">回到首页</el-button>
    </header>

    <section class="result-body">
      <TrashVoidMascot :size="250" eating />
      <h1>本次吃掉 {{ freedGb }} GB</h1>
      <p class="muted">{{ count }} 项垃圾已被虚空吞掉，先躺在回收站里。</p>
      <p v-if="failed" class="result-warning">另有 {{ failed }} 项因正在使用或权限不足，未能处理。</p>
      <div class="result-actions">
        <el-button size="large" @click="openRecycleBin">想恢复到回收站</el-button>
        <el-button type="primary" size="large" @click="$emit('again')">再扫一轮</el-button>
        <el-button size="large" class="advanced-entry" @click="$emit('advanced')">进入进阶模式</el-button>
      </div>
    </section>
  </main>
</template>

<style scoped>
.result-body {
  position: relative;
  z-index: 1;
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
}

.result-body h1 {
  margin: 26px 0 8px;
  font-size: 38px;
  color: var(--green-soft);
}

.result-body p {
  margin: 0 0 26px;
}

.result-warning {
  color: #f5c46b;
}

.result-actions {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  justify-content: center;
}
</style>
