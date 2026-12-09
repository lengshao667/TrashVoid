<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Guide, ChatDotRound, ChatRound, Reading, SwitchButton, Monitor, FolderOpened, CollectionTag } from '@element-plus/icons-vue'
import { storageTipGroups, storageTipsCheckedAt } from '../data/storage-tips.mjs'
import { cacheGuides } from '../data/cache-guides.mjs'
const props = defineProps({ focusTip: Boolean })
const emit = defineEmits(['feature', 'guide', 'tip-opened'])
const api = window.trashVoidAPI
const orderedGroups = storageTipGroups.map(group => ({
  ...group,
  items: [...group.items].sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
}))
const activeTipBoard = ref(orderedGroups[0]?.id || 'windows')
const activeTipGroup = computed(() => orderedGroups.find(group => group.id === activeTipBoard.value) || orderedGroups[0] || null)
watch(() => props.focusTip, async requested => {
  if (!requested) return
  const targetGroup = orderedGroups.find(group => group.items.some(item => item.id === 'windows-update-cleanup'))
  if (targetGroup) activeTipBoard.value = targetGroup.id
  await nextTick()
  const tip = document.querySelector('.more-tip[data-tip="windows-update-cleanup"]')
  if (tip) {
    tip.open = true
    tip.scrollIntoView({ block: 'center', behavior: 'smooth' })
  } else {
    document.querySelector('.more-tips')?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }
  emit('tip-opened')
}, { immediate: true })
function difficultyTone(level) {
  if (level === '简单') return 'is-easy'
  if (level === '进阶') return 'is-advanced'
  return 'is-normal'
}
async function openSource(url) {
  try {
    if (!api?.openReference) throw new Error('desktop API unavailable')
    await api.openReference(url)
  } catch { ElMessage.error('暂时无法打开教程链接，请检查浏览器后重试。') }
}
const guideOpen = ref(false)
const tipsHeading = ref(null)
function openTips() {
  tipsHeading.value?.focus({ preventScroll: true })
  tipsHeading.value?.scrollIntoView({ block: 'start', inline: 'nearest' })
}
const activeGuide = ref(null)
function openCacheGuide(guide) {
  activeGuide.value = guide
  guideOpen.value = true
}
</script>

<template>
  <main class="more-page workspace-page">
    <section class="workspace-panel">
    <header class="more-heading workspace-heading">
      <h1>更多</h1>
    </header>
    <div class="more-workbench">
    <aside class="more-shortcuts" aria-label="工具与帮助">
      <section class="more-tools" aria-labelledby="more-system-title">
        <h2 id="more-system-title">系统工具</h2>
        <button type="button" @click="emit('feature', 'startup')"><el-icon aria-hidden="true"><SwitchButton /></el-icon>开机启动项<span class="cache-guide-label" aria-hidden="true">管理</span></button>
      </section>
      <section class="more-tools" data-guide="cache" aria-labelledby="more-help-title">
        <h2 id="more-help-title">引导与教程</h2>
        <button type="button" @click="emit('guide')"><el-icon aria-hidden="true"><Guide /></el-icon>新手指引</button>
        <button type="button" @click="openTips"><el-icon aria-hidden="true"><Reading /></el-icon>冷门技巧</button>
        <button v-for="guide in cacheGuides" :key="guide.name" type="button" aria-haspopup="dialog" @click="openCacheGuide(guide)">
          <el-icon aria-hidden="true"><component :is="guide.name === 'QQ' ? ChatRound : ChatDotRound" /></el-icon>{{ guide.label }}
          <span class="cache-guide-label" aria-hidden="true">教程</span>
        </button>
      </section>
    </aside>
    <el-dialog v-model="guideOpen" :title="activeGuide?.title || ''" width="min(560px, 94vw)" append-to-body>
      <p class="cache-guide-text">{{ activeGuide?.text }}</p>
      <p class="cache-guide-caution">注意：{{ activeGuide?.caution }}</p>
    </el-dialog>
    <section class="more-tips" aria-labelledby="more-tips-title">
      <div class="more-section-heading">
        <h2 id="more-tips-title" ref="tipsHeading" tabindex="-1">冷门技巧</h2>
        <span class="more-tips-hint">点开单条查看步骤</span>
      </div>
      <p class="more-sources">仅使用对应软件或系统的官方资料 · 链接核对：{{ storageTipsCheckedAt }}。</p>
      <div class="more-segment" role="tablist" aria-label="冷门技巧板块">
        <button
          v-for="group in orderedGroups"
          :key="group.id"
          type="button"
          role="tab"
          class="more-segment-btn"
          :class="{ 'is-active': activeTipBoard === group.id }"
          :aria-selected="activeTipBoard === group.id"
          @click="activeTipBoard = group.id"
        >{{ group.title }}（{{ group.items.length }}）</button>
      </div>
      <div v-if="activeTipGroup" class="tip-board-panel" :data-board="activeTipGroup.id" role="tabpanel">
        <div class="tip-board-intro">
          <span class="tip-board-icon" :class="`is-${activeTipGroup.id}`" aria-hidden="true">
            <el-icon v-if="activeTipGroup.id === 'windows'"><Monitor /></el-icon>
            <el-icon v-else-if="activeTipGroup.id === 'software'"><FolderOpened /></el-icon>
            <el-icon v-else><CollectionTag /></el-icon>
          </span>
          <span class="tip-board-subtitle">{{ activeTipGroup.subtitle }}</span>
        </div>
        <div class="tip-board-list">
          <details v-for="tip in activeTipGroup.items" :key="tip.id" class="more-tip" :data-tip="tip.id">
            <summary>
              <strong :title="tip.title">{{ tip.title }}</strong>
              <span class="tip-meta">
                <em class="tip-difficulty" :class="difficultyTone(tip.difficulty)">{{ tip.difficulty }}</em>
                <span class="tip-effect">{{ tip.effect }}</span>
              </span>
            </summary>
            <div class="more-tip-detail">
              <p class="tip-summary">{{ tip.summary }}</p>
              <div v-if="tip.explanation || tip.example" class="tip-context">
                <p v-if="tip.explanation" class="tip-context-row"><b>说白了</b>{{ tip.explanation }}</p>
                <p v-if="tip.example" class="tip-example tip-context-row"><b>举个例子</b>{{ tip.example }}</p>
              </div>
              <p class="tip-audience"><b>适合谁</b>{{ tip.audience }}</p>
              <div class="tip-steps">
                <b>怎么做</b>
                <ol>
                  <li v-for="step in tip.steps" :key="step">
                    <template v-for="(part, index) in step.split(/(→)/u)" :key="index"><span v-if="part === '→'" class="tip-path-arrow">{{ part }}</span><template v-else>{{ part }}</template></template>
                  </li>
                </ol>
              </div>
              <p class="tip-note"><b>注意</b>{{ tip.note }}</p>
              <div class="tip-links"><button v-for="link in tip.tutorials" :key="link.url" type="button" @click="openSource(link.url)">{{ link.label }}</button></div>
              <button v-if="tip.discussion" class="tip-discussion" type="button" @click="openSource(tip.discussion.url)">相关讨论：{{ tip.discussion.label }}</button>
            </div>
          </details>
        </div>
      </div>
    </section>
    </div>
    </section>
  </main>
</template>

<style scoped>
.more-page.workspace-page{height:100dvh;min-height:0;padding-bottom:16px;overflow:hidden}
.more-page>.workspace-panel{min-height:0;overflow:auto}
.more-workbench{display:grid;grid-template-columns:minmax(200px,24%) minmax(0,1fr);gap:30px;flex:1 1 0;min-height:180px}
.more-shortcuts,.more-tips{min-width:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;padding:2px 10px 14px 2px}
.more-shortcuts{padding-right:16px;border-right:1px solid var(--line)}
.more-tools{display:grid;gap:5px;padding-bottom:15px}
.more-tools+.more-tools{border-top:1px solid var(--line);padding-top:16px}
.more-tools h2{margin:0 0 7px;font-size:14px;font-weight:600;color:var(--text)}
.more-tools>button.more-tool,.more-tools>button{display:flex;align-items:center;gap:9px;text-align:left;min-height:36px}
.more-tools .el-icon{color:var(--accent);flex-shrink:0}
.cache-guide-label{margin-left:auto;color:var(--muted);font-size:11px;white-space:nowrap}
.more-tools button,.more-tip-detail button{padding:7px 11px;border:1px solid #dce5f0;border-radius:7px;background:#fff;color:#30455d;font:inherit;font-size:12px;cursor:pointer}
.more-tools button:hover,.more-tip-detail button:hover{border-color:var(--accent);color:var(--accent)}
.more-tools>button{border-color:transparent;background:transparent}
.more-tools>button:hover{border-color:transparent;background:var(--accent-soft)}
.cache-guide-text{margin:0;color:#44566b;font-size:13px;line-height:1.7}
.cache-guide-caution{margin:10px 0 0;color:var(--muted);font-size:12px;line-height:1.7}

.more-section-heading{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin:0 0 6px}
.more-section-heading h2{margin:0;font-size:16px}
.more-tips-hint{color:var(--muted);font-size:12px;white-space:nowrap}
.more-sources{margin:0 0 14px;color:var(--muted);font-size:12px;line-height:1.6}

.more-segment{display:inline-grid;grid-auto-flow:column;grid-auto-columns:1fr;padding:3px;border-radius:10px;background:var(--fill,#eef1f6);margin:0 0 14px;max-width:100%}
.more-segment-btn{border:0;background:transparent;color:var(--muted);font:inherit;font-size:13px;font-weight:500;padding:7px 16px;border-radius:7.5px;cursor:pointer;white-space:nowrap;transition:background-color .16s cubic-bezier(0.22,1,0.36,1),color .16s cubic-bezier(0.22,1,0.36,1),box-shadow .16s cubic-bezier(0.22,1,0.36,1)}
.more-segment-btn:hover{color:var(--text)}
.more-segment-btn.is-active{background:#ffffff;color:var(--text);font-weight:600;box-shadow:0 1px 3px rgba(15,23,42,.08),0 0 0 .5px rgba(15,23,42,.06)}
.more-segment-btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.tip-board-panel{display:grid;gap:10px}
.tip-board-intro{display:flex;align-items:center;gap:10px;padding:2px 0 4px}
.tip-board-icon{display:grid;place-items:center;width:28px;height:28px;border-radius:8px;font-size:15px;flex-shrink:0}
.tip-board-icon.is-windows{background:#eaf3ff;color:#0071e3}
.tip-board-icon.is-software{background:#e9f7ef;color:#1f8a4c}
.tip-board-icon.is-steam{background:#eef1ff;color:#4f46e5}
.tip-board-subtitle{color:var(--muted);font-size:12.5px;line-height:1.5;overflow-wrap:anywhere}

.tip-board-list{display:grid;gap:9px;padding:0;border-top:0;background:transparent}
@media(prefers-reduced-motion:reduce){.more-segment-btn{transition:none}}
.more-tip{border:1px solid #e4ebf3;border-radius:11px;background:#fff;transition:border-color .15s ease,box-shadow .15s ease}
.more-tip:hover{border-color:#cbd5e1}
.more-tip[open]{border-color:rgba(0,113,227,.32);box-shadow:0 4px 12px rgba(15,23,42,.04)}
.more-tip>summary{display:grid;grid-template-columns:12px minmax(0,1fr) auto;align-items:center;gap:10px;min-height:46px;padding:10px 14px;cursor:pointer;list-style:none}
.more-tip>summary::-webkit-details-marker{display:none}
.more-tip>summary::before{content:'';justify-self:center;width:5px;height:5px;border-right:1.6px solid var(--accent);border-bottom:1.6px solid var(--accent);transform:rotate(-45deg)}
.more-tip[open]>summary::before{transform:rotate(45deg) translate(-1px,-1px)}
.more-tip>summary strong{min-width:0;font-size:13px;font-weight:600;color:var(--label);line-height:1.5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.more-tip>summary .tip-meta{display:inline-flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:6px;min-width:0;color:var(--muted);font-size:12px;line-height:1.5}
.tip-difficulty{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-style:normal;font-size:11px;font-weight:600;line-height:1.5;white-space:nowrap}
.tip-difficulty.is-easy{background:#eaf7ee;color:#1f7a3f}
.tip-difficulty.is-normal{background:#edf4ff;color:#1d5fbf}
.tip-difficulty.is-advanced{background:#fff4e2;color:#a85d00}
.tip-effect{color:var(--muted);font-size:12px;overflow-wrap:anywhere}

.more-tip-detail{display:grid;gap:10px;padding:12px 16px 15px;border-top:1px solid #eef2f7}
.more-tip-detail p{max-width:900px;margin:0;color:#44566b;font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.more-tip-detail .tip-summary{color:#1d1d1f;font-size:13px;line-height:1.65}
.tip-context{display:grid;gap:6px;padding:9px 12px;border-radius:9px;background:#f4f7fb}
.tip-context-row{font-size:12.5px;color:#44566b}
.tip-audience{font-size:12.5px}
.tip-audience b,.tip-context-row b{display:inline-block;margin:0 6px 0 0;padding:1px 6px;border-radius:5px;background:#eef2f7;color:#334155;font-size:11px;font-weight:600;line-height:1.5;vertical-align:1px}
.tip-example{color:#1d1d1f!important}
.tip-steps{max-width:900px;padding:11px 14px;border:1px solid #e6edf5;border-radius:10px;background:#f9fbfd;color:#334155;font-size:13px;line-height:1.65}
.tip-steps>b{display:block;margin:0 0 6px;color:var(--label);font-size:12.5px;font-weight:700}
.tip-steps ol{display:grid;gap:7px;margin:0;padding-left:20px}
.tip-steps li{padding-left:3px;margin:0;overflow-wrap:anywhere}
.tip-path-arrow{color:var(--accent);font-weight:700}
.more-tip-detail .tip-note{padding:9px 12px;border:1px solid #f4dfb6;border-radius:9px;background:#fffaf0;color:#784b08;font-size:12.5px;line-height:1.6}
.more-tip-detail .tip-note b{display:inline-block;margin:0 6px 0 0;padding:1px 6px;border-radius:5px;background:#fde9c3;color:#784b08;font-size:11px;font-weight:700;line-height:1.5;vertical-align:1px}
.tip-links{display:flex;flex-wrap:wrap;gap:8px;margin-top:2px}
.more-tip-detail .tip-discussion{margin-top:4px;padding:3px 0;border:0;background:transparent;color:#718298;font-size:11px;text-align:left}
.more-page button:focus-visible,.tip-board-head:focus-visible,.more-tip>summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px}

@media(max-width:900px){
  .more-tip>summary{grid-template-columns:12px minmax(0,1fr);align-items:start;gap:5px 8px}
  .more-tip>summary strong,.more-tip>summary .tip-meta{grid-column:2}
  .more-tip>summary .tip-meta{justify-content:flex-start}
}
@media(max-width:760px){
  .more-workbench{display:block;overflow:auto}
  .more-shortcuts,.more-tips{overflow:visible}
  .more-shortcuts{border-right:0;border-bottom:1px solid var(--line);margin-bottom:18px;padding-right:2px}
  .more-tools{grid-template-columns:repeat(auto-fit,minmax(135px,1fr))}
  .more-tools h2{grid-column:1/-1}
}
@media(max-width:520px){
  .more-section-heading{align-items:flex-start;flex-direction:column;gap:4px}
  .tip-board-head{grid-template-columns:32px minmax(0,1fr) 14px;gap:8px 10px;padding:12px}
  .tip-board-icon{width:32px;height:32px;font-size:15px}
  .tip-board-count{grid-column:2;justify-self:start}
  .tip-board-head::after{grid-column:3;grid-row:1}
  .tip-board-list{padding:10px}
  .more-tip>summary{padding:10px 11px}
  .more-tip-detail{padding:10px 12px 13px}
}
</style>
