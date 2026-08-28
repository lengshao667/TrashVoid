<script setup>
import TrashVoidMascot from '../components/TrashVoidMascot.vue'

defineEmits(['start', 'back'])

const steps = [
  {
    icon: 'Search',
    title: '先认识清理项',
    desc: '系统、应用、我的文件、临时垃圾，先看懂谁占了空间。'
  },
  {
    icon: 'DocumentChecked',
    title: '每一项都解释清楚',
    desc: '清理清单里每一项都告诉你这是什么、删了会怎样。'
  },
  {
    icon: 'Delete',
    title: '删完先进回收站',
    desc: '被吞掉的东西先躺在回收站，后悔了还能捞回来。'
  },
  {
    icon: 'Lock',
    title: '绝对不能删的只能看',
    desc: '影响电脑正常运行的系统文件只读展示，不给你勾选的机会。'
  }
]
</script>

<template>
  <main class="page guide-page">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">TV</span> TrashVoid</div>
      <el-button text @click="$emit('back')">返回首页</el-button>
    </header>

    <section class="guide-body">
      <div class="guide-head">
        <TrashVoidMascot :size="150" />
        <div>
          <h1>先认识，再动手</h1>
          <p class="muted">不用懂电脑，跟着走就行。</p>
        </div>
      </div>

      <div class="step-list">
        <article v-for="(step, i) in steps" :key="step.title" class="step-item">
          <span class="step-num">{{ i + 1 }}</span>
          <span class="step-icon"><el-icon :size="24"><component :is="step.icon" /></el-icon></span>
          <div class="step-main">
            <strong>{{ step.title }}</strong>
            <p>{{ step.desc }}</p>
          </div>
        </article>
      </div>

      <div class="guide-actions">
        <el-button type="primary" size="large" @click="$emit('start')">开始体检</el-button>
        <el-button size="large" @click="$emit('back')">返回首页</el-button>
      </div>
    </section>
  </main>
</template>

<style scoped>
.guide-page {
  padding-bottom: 40px;
}

.guide-body {
  position: relative;
  z-index: 1;
  flex: 1;
  max-width: 720px;
  width: 100%;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
}

.guide-head {
  display: flex;
  align-items: center;
  gap: 26px;
  padding: 12px 0 22px;
}

.guide-head h1 {
  margin: 0 0 8px;
  font-size: 34px;
}

.guide-head p {
  margin: 0;
}

.step-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.step-item {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 16px 18px;
  background: rgba(12, 24, 48, 0.82);
  border: 1px solid var(--line);
  border-radius: 8px;
}

.step-num {
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: var(--green);
  color: #04121a;
  font-size: 13px;
  font-weight: 800;
}

.step-icon {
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

.step-main {
  flex: 1;
  min-width: 0;
}

.step-main strong {
  display: block;
  font-size: 16px;
  color: var(--green-soft);
}

.step-main p {
  margin: 5px 0 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--muted);
}

.guide-actions {
  display: flex;
  gap: 12px;
  justify-content: center;
  margin-top: 26px;
}
</style>