<script setup>
import TrashVoidMascot from '../components/TrashVoidMascot.vue'

defineEmits(['start', 'guide', 'advanced'])
</script>

<template>
  <main class="page welcome-page">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">TV</span> TrashVoid</div>
      <el-button text class="advanced-entry" @click="$emit('advanced')">进阶模式</el-button>
    </header>

    <section class="welcome-hero">
      <div class="welcome-stage">
        <TrashVoidMascot :size="360" />
      </div>
      <h1>把垃圾交给虚空</h1>
      <p class="welcome-sub">垃圾归零，电脑轻一点。</p>

      <button class="guide-entry" @click="$emit('guide')">
        <span class="guide-icon"><el-icon><Reading /></el-icon></span>
        <span class="guide-text">
          <strong>新手引导</strong>
          <span>先认识清理项，再动手，删了还能反悔</span>
        </span>
        <el-icon class="guide-arrow"><ArrowRight /></el-icon>
      </button>

      <el-button type="primary" size="large" class="cta-btn" @click="$emit('start')">开始体检</el-button>
    </section>
  </main>
</template>

<style scoped>
.welcome-page {
  align-items: center;
}

.welcome-hero {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  flex: 1;
  text-align: center;
  padding-bottom: 48px;
}

.welcome-stage {
  position: relative;
  display: grid;
  place-items: center;
  width: min(500px, 82vw);
  height: 370px;
}

.welcome-stage .trashvoid-mascot {
  z-index: 1;
}

.welcome-hero h1 {
  margin: 8px 0 8px;
  font-size: 44px;
  letter-spacing: 0;
  color: var(--green-soft);
}

.welcome-sub {
  margin: 0;
  font-size: 18px;
  color: var(--muted);
}

.guide-entry {
  display: flex;
  align-items: center;
  gap: 14px;
  width: min(460px, 100%);
  margin-top: 28px;
  padding: 14px 18px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: rgba(12, 24, 48, 0.82);
  color: var(--text);
  cursor: pointer;
  text-align: left;
  transition: border-color 0.18s ease, transform 0.18s ease;
}

.guide-entry:hover {
  border-color: rgba(69, 240, 168, 0.55);
  transform: translateY(-2px);
}

.guide-icon {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  flex-shrink: 0;
  border-radius: 8px;
  background: rgba(69, 240, 168, 0.12);
  border: 1px solid rgba(69, 240, 168, 0.35);
  color: var(--green);
  font-size: 20px;
}

.guide-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.guide-text strong {
  font-size: 16px;
  color: var(--green-soft);
}

.guide-text span {
  font-size: 13px;
  color: var(--muted);
}

.guide-arrow {
  flex-shrink: 0;
  color: var(--green);
  font-size: 18px;
}

.cta-btn {
  margin-top: 24px;
  min-width: 230px;
  height: 58px;
  font-size: 19px;
  letter-spacing: 1px;
  box-shadow: 0 0 0 1px rgba(183, 247, 220, 0.3), 0 10px 28px rgba(69, 240, 168, 0.24);
  transition: transform 0.18s ease, box-shadow 0.18s ease;
}

.cta-btn:hover {
  transform: translateY(-2px) scale(1.02);
  box-shadow: 0 0 0 1px rgba(183, 247, 220, 0.55), 0 14px 34px rgba(69, 240, 168, 0.34);
}
</style>
