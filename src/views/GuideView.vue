<script setup>
import TrashVoidMascot from '../components/TrashVoidMascot.vue'

defineEmits(['start', 'back'])

const steps = [
  {
    icon: 'Search',
    title: '跟箭头选择磁盘',
    desc: '先选择要检查的盘；不确定时保持默认 C 盘即可。'
  },
  {
    icon: 'Loading',
    title: '开始扫描并等待',
    desc: '进度到 100% 后会自动进入结果页，不需要反复点击。'
  },
  {
    icon: 'DocumentChecked',
    title: '看懂四类扫描结果',
    desc: '系统只读；软件按桌面快捷方式或下载的图形界面程序识别；个人文件需确认。'
  },
  {
    icon: 'Delete',
    title: '一键选择低风险',
    desc: '指引只帮你选中安全项目，真正清理前仍由你最后确认。'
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
          <h1>跟着箭头跑一次</h1>
          <p class="muted">不用记步骤，指引会出现在真实操作页面。</p>
        </div>
      </div>

      <div class="step-list">
        <template v-for="(step, i) in steps" :key="step.title">
          <article class="step-item">
            <span class="step-num">{{ i + 1 }}</span>
            <span class="step-icon"><el-icon :size="24"><component :is="step.icon" /></el-icon></span>
            <div class="step-main">
              <strong>{{ step.title }}</strong>
              <p>{{ step.desc }}</p>
            </div>
          </article>
          <span v-if="i < steps.length - 1" class="step-arrow" aria-hidden="true">↓</span>
        </template>
      </div>

      <p class="guide-safety">指引不会自动删除文件，最终清理仍需你亲自确认。</p>
      <div class="guide-actions">
        <el-button type="primary" size="large" @click="$emit('start')">开始跟着操作</el-button>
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

.step-arrow {
  align-self: flex-start;
  margin: -8px 0 -8px 25px;
  color: var(--green);
  font-size: 25px;
  font-weight: 900;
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

.guide-safety {
  margin: 20px 0 0;
  color: #c9b784;
  font-size: 13px;
  text-align: center;
}
</style>
