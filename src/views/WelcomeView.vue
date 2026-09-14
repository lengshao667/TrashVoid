<script setup>
import TrashVoidMascot from '../components/TrashVoidMascot.vue'

defineEmits(['start', 'quick', 'guide', 'advanced'])
</script>

<template>
  <main class="page welcome-page">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">TV</span> TrashVoid</div>
      <el-button text class="advanced-entry" @click="$emit('advanced')">进阶模式</el-button>
    </header>

    <section class="welcome-hero">
      <div class="welcome-stage">
        <TrashVoidMascot :size="320" />
      </div>
      <h1>看懂空间，再放心清理</h1>
      <p class="welcome-sub">少删一点，删对一点。</p>

      <div class="welcome-actions">
        <el-button type="primary" size="large" class="cta-btn" @click="$emit('quick')">
          一键安全清理
        </el-button>
        <el-button size="large" class="scan-btn" @click="$emit('start')">查看空间原因</el-button>
      </div>

      <p class="quick-note">
        只清理成熟规则确认的低风险缓存，个人文件、聊天记录和需确认项都不会动；清理内容会进入回收站。
      </p>

      <button class="guide-entry" @click="$emit('guide')">
        <span class="guide-icon"><el-icon><Reading /></el-icon></span>
        <span class="guide-text">
          <strong>新手引导</strong>
          <span>第一次使用？花一分钟了解清理规则</span>
        </span>
        <el-icon class="guide-arrow"><ArrowRight /></el-icon>
      </button>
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
  padding-bottom: 24px;
}

.welcome-stage {
  position: relative;
  display: grid;
  place-items: center;
  width: min(500px, 82vw);
  height: 315px;
}

.welcome-stage .trashvoid-mascot {
  z-index: 1;
}

.welcome-hero h1 {
  margin: 8px 0 8px;
  font-size: 40px;
  letter-spacing: 0;
  color: var(--green-soft);
}

.welcome-sub {
  margin: 0;
  font-size: 18px;
  color: var(--muted);
}

.welcome-actions {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  margin-top: 28px;
}

.quick-note {
  max-width: 610px;
  margin: 14px 0 0;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.6;
}

.guide-entry {
  display: flex;
  align-items: center;
  gap: 14px;
  width: min(430px, 100%);
  margin-top: 20px;
  padding: 10px 14px;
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
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  border-radius: 8px;
  background: rgba(69, 240, 168, 0.12);
  border: 1px solid rgba(69, 240, 168, 0.35);
  color: var(--green);
  font-size: 17px;
}

.guide-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.guide-text strong {
  font-size: 14px;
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
  min-width: 230px;
  height: 58px;
  font-size: 19px;
  letter-spacing: 1px;
  box-shadow: 0 0 0 1px rgba(183, 247, 220, 0.3), 0 10px 28px rgba(69, 240, 168, 0.24);
  transition: transform 0.18s ease, box-shadow 0.18s ease;
}

.scan-btn {
  min-width: 160px;
  height: 58px;
  border-color: var(--line);
  background: rgba(12, 24, 48, 0.82);
  color: var(--green-soft);
}

@media (max-width: 620px) {
  .welcome-actions {
    width: 100%;
    flex-direction: column;
  }

  .cta-btn,
  .scan-btn {
    width: min(360px, 100%);
  }
}

.cta-btn:hover {
  transform: translateY(-2px) scale(1.02);
  box-shadow: 0 0 0 1px rgba(183, 247, 220, 0.55), 0 14px 34px rgba(69, 240, 168, 0.34);
}
</style>
