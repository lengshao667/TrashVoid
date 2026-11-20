<script setup>
import { nextTick, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Cpu, RefreshLeft, Guide, ChatDotRound, ChatRound, Reading } from '@element-plus/icons-vue'
import { storageTipGroups, storageTipsCheckedAt } from '../data/storage-tips.mjs'
import { cacheGuides } from '../data/cache-guides.mjs'
const props = defineProps({ focusTip: Boolean })
const emit = defineEmits(['feature', 'guide', 'tip-opened'])
watch(() => props.focusTip, async requested => {
  if (!requested) return
  await nextTick()
  const tip = document.querySelector('.more-tip[data-tip="windows-update-cleanup"]')
  if (tip) { tip.open = true; tip.scrollIntoView({ block: 'center', behavior: 'smooth' }) }
  else document.querySelector('.more-tips')?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  emit('tip-opened')
}, { immediate: true })
const api = window.trashVoidAPI
const orderedGroups = storageTipGroups.map(group => ({ ...group, items: [...group.items].sort((a, b) => (a.order ?? 999) - (b.order ?? 999)) }))
async function openSource(url) {
  try {
    if (!api?.openAiSource) throw new Error('desktop API unavailable')
    await api.openAiSource(url)
  } catch { ElMessage.error('暂时无法打开教程链接，请检查浏览器后重试。') }
}
function openRecovery() { window.dispatchEvent(new CustomEvent('trashvoid-open-recovery')) }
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
      <section class="more-tools" aria-labelledby="more-tools-title">
        <h2 id="more-tools-title">查看与恢复</h2>
        <button type="button" @click="emit('feature', 'memory')"><el-icon aria-hidden="true"><Cpu /></el-icon>运行内存</button>
        <button type="button" @click="openRecovery"><el-icon aria-hidden="true"><RefreshLeft /></el-icon>清理恢复记录</button>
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
      <div class="more-section-heading"><h2 id="more-tips-title" ref="tipsHeading" tabindex="-1">冷门技巧</h2></div>
      <p class="more-sources">仅使用对应软件或系统的官方资料 · 链接核对：{{ storageTipsCheckedAt }}。</p>
      <section v-for="group in orderedGroups" :key="group.title" class="tip-group">
        <h3 v-if="orderedGroups.length > 1">{{ group.title }}</h3>
        <details v-for="tip in group.items" :key="tip.id" class="more-tip" :data-tip="tip.id">
          <summary><strong>{{ tip.title }}</strong><span>{{ tip.summary }}</span><span class="tip-meta">{{ tip.difficulty }} · {{ tip.effect }}</span></summary>
          <div class="more-tip-detail">
            <p v-if="tip.explanation"><b>说白了</b>{{ tip.explanation }}</p>
            <p v-if="tip.example" class="tip-example"><b>举个例子</b>{{ tip.example }}</p>
            <p><b>适合谁</b>{{ tip.audience }}</p>
            <div v-if="tip.steps?.length" class="tip-steps"><b>怎么做</b><ol><li v-for="step in tip.steps" :key="step">{{ step }}</li></ol></div>
            <p v-else><b>怎么做</b>{{ tip.action }}</p>
            <p class="tip-note"><b>注意</b>{{ tip.note }}</p>
            <div class="tip-links"><button v-for="link in tip.tutorials" :key="link.url" type="button" @click="openSource(link.url)">{{ link.label }}</button></div>
            <button v-if="tip.discussion" class="tip-discussion" type="button" @click="openSource(tip.discussion.url)">相关讨论：{{ tip.discussion.label }}</button>
          </div>
        </details>
      </section>
    </section>
    </div>
    </section>
  </main>
</template>

<style scoped>
.more-page.workspace-page{height:100dvh;min-height:0;padding-bottom:16px;overflow:hidden}
.more-page>.workspace-panel{min-height:0;overflow:auto}
.more-workbench{display:grid;grid-template-columns:minmax(200px,24%) minmax(0,1fr);gap:30px;flex:1 1 0;min-height:180px}
.more-shortcuts,.more-tips{min-width:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;padding:2px 10px 12px 2px}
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
.more-section-heading{display:flex;align-items:baseline;justify-content:space-between;gap:16px;margin:23px 0 8px}
.more-section-heading h2{margin:0;font-size:16px}
.more-tips .more-section-heading{margin-top:0}
.tip-group+.tip-group{margin-top:24px}
.more-section-heading p{margin:0;color:#728195;font-size:12px}
.more-sources{margin:0 0 12px;color:var(--muted);font-size:12px;line-height:1.6}.tip-group{margin-top:8px}.tip-group h3{margin:0 0 8px;color:var(--text);font-size:14px}
.more-tip{border-top:1px solid #dce5f0}
.more-tip:last-child{border-bottom:1px solid #dce5f0}
.more-tip summary{display:grid;grid-template-columns:8px minmax(180px,.9fr) minmax(0,1.5fr) minmax(110px,.65fr);align-items:center;gap:14px;min-height:48px;padding:8px 0;cursor:pointer;list-style:none}
.more-tip summary::-webkit-details-marker{display:none}
.more-tip summary::before{width:8px;color:var(--accent);font-size:16px;content:'›'}
.more-tip[open] summary::before{content:'⌄'}
.more-tip summary strong{min-width:0;font-size:13px;line-height:1.6}
.more-tip summary span{min-width:0;color:var(--muted);font-size:12px;overflow-wrap:anywhere}.more-tip summary .tip-meta{color:var(--muted);font-size:12px;text-align:right;line-height:1.6}
.more-tip-detail{padding:0 0 15px 26px}
.more-tip-detail p{max-width:900px;margin:0 0 9px;color:#44566b;font-size:13px;line-height:1.65}
.tip-steps{max-width:900px;margin:0 0 10px;color:#44566b;font-size:13px;line-height:1.6}.tip-steps>b{display:block;margin:0 0 4px;color:var(--label);font-size:13px;font-weight:700}.tip-steps ol{margin:6px 0 0;padding-left:22px}.tip-steps li{padding-left:3px;margin:0 0 6px;overflow-wrap:anywhere}.tip-example{color:var(--text)!important}
.more-tip-detail p b{display:block;margin:0 0 2px;color:var(--label);font-size:13px;font-weight:700}.more-tip-detail .tip-note{color:#617084}.tip-links{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}.more-tip-detail .tip-discussion{margin-top:9px;padding:3px 0;border:0;background:transparent;color:#718298;font-size:11px;text-align:left}
.more-page button:focus-visible,.more-tip summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media(max-width:700px){.more-section-heading{align-items:flex-start;flex-direction:column;gap:5px}.more-tip summary{grid-template-columns:8px minmax(0,1fr);align-items:start;gap:4px 8px;padding:12px 0}.more-tip summary strong,.more-tip summary span{grid-column:2}.more-tip summary .tip-meta{text-align:left}}
@media(max-width:900px){.more-tip summary{grid-template-columns:8px minmax(0,1fr);gap:4px 8px}.more-tip summary strong,.more-tip summary span{grid-column:2}.more-tip summary .tip-meta{text-align:left}}
@media(max-width:760px){.more-workbench{display:block;overflow:auto}.more-shortcuts,.more-tips{overflow:visible}.more-shortcuts{border-right:0;border-bottom:1px solid var(--line);margin-bottom:18px}.more-tools{grid-template-columns:repeat(auto-fit,minmax(135px,1fr))}.more-tools h2{grid-column:1/-1}}
</style>
