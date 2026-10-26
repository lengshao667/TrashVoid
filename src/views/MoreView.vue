<script setup>
import { ElMessage } from 'element-plus'
import { storageTipGroups, storageTipsCheckedAt } from '../data/storage-tips.mjs'
import { cacheGuides } from '../data/cache-guides.mjs'
const emit = defineEmits(['feature', 'guide'])
const api = window.trashVoidAPI
const orderedGroups = storageTipGroups.map(group => ({ ...group, items: [...group.items].sort((a, b) => (a.order ?? 999) - (b.order ?? 999)) }))
async function openSource(url) {
  try {
    if (!api?.openAiSource) throw new Error('desktop API unavailable')
    await api.openAiSource(url)
  } catch { ElMessage.error('暂时无法打开教程链接，请检查浏览器后重试。') }
}
function openRecovery() { window.dispatchEvent(new CustomEvent('trashvoid-open-recovery')) }
</script>

<template>
  <main class="more-page workspace-page">
    <section class="workspace-panel">
    <header class="more-heading workspace-heading">
      <h1>更多</h1>
    </header>
    <section class="more-tools" data-guide="cache" aria-label="其他工具">
      <button type="button" @click="emit('feature', 'memory')">运行内存</button>
      <button type="button" @click="openRecovery">清理恢复记录</button>
      <button type="button" @click="emit('guide')">新手指引</button>
    </section>
    <section class="cache-hints" aria-label="微信和 QQ 缓存清理提示">
      <p v-for="guide in cacheGuides" :key="guide.name"><strong>{{ guide.label }}</strong>{{ guide.text }}<span>注意：{{ guide.caution }}</span></p>
    </section>
    <section class="more-tips" aria-labelledby="more-tips-title">
      <div class="more-section-heading"><h2 id="more-tips-title">冷门技巧</h2></div>
      <p class="more-sources">仅使用对应软件或系统的官方资料 · 链接核对：{{ storageTipsCheckedAt }}。</p>
      <section v-for="group in orderedGroups" :key="group.title" class="tip-group">
        <h3 v-if="orderedGroups.length > 1">{{ group.title }}</h3>
        <details v-for="tip in group.items" :key="tip.id" class="more-tip">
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
    </section>
  </main>
</template>

<style scoped>
.more-tools{display:flex;align-items:center;flex-wrap:wrap;gap:7px;padding:12px 0;border-top:1px solid #dce5f0;border-bottom:1px solid #dce5f0}
.more-tools button,.more-tip-detail button{padding:7px 11px;border:1px solid #dce5f0;border-radius:7px;background:#fff;color:#30455d;font:inherit;font-size:12px;cursor:pointer}
.more-tools button:hover,.more-tip-detail button:hover{border-color:var(--accent);color:var(--accent)}
.cache-hints{margin:14px 0 0}
.cache-hints p{max-width:900px;margin:0 0 10px;color:#44566b;font-size:12px;line-height:1.7}
.cache-hints strong{display:inline-block;margin-right:6px;color:#30455d}
.cache-hints span{display:block;margin-top:2px;color:var(--muted);font-size:11px;line-height:1.6}
.more-section-heading{display:flex;align-items:baseline;justify-content:space-between;gap:16px;margin:23px 0 8px}
.more-section-heading h2{margin:0;font-size:16px}
.more-section-heading p{margin:0;color:#728195;font-size:12px}
.more-sources{margin:0 0 12px;color:var(--muted);font-size:12px;line-height:1.6}.tip-group{margin-top:8px}.tip-group h3{margin:0 0 8px;color:var(--text);font-size:14px}
.more-tip{border-top:1px solid #dce5f0}
.more-tip:last-child{border-bottom:1px solid #dce5f0}
.more-tip summary{display:grid;grid-template-columns:8px minmax(180px,.9fr) minmax(0,1.5fr) minmax(110px,.65fr);align-items:center;gap:14px;min-height:48px;padding:10px 0;cursor:pointer;list-style:none}
.more-tip summary::-webkit-details-marker{display:none}
.more-tip summary::before{width:8px;color:var(--accent);font-size:16px;content:'›'}
.more-tip[open] summary::before{content:'⌄'}
.more-tip summary strong{min-width:0;font-size:13px;line-height:1.6}
.more-tip summary span{min-width:0;color:var(--muted);font-size:12px;overflow-wrap:anywhere}.more-tip summary .tip-meta{color:var(--muted);font-size:12px;text-align:right;line-height:1.6}
.more-tip-detail{padding:0 0 15px 26px}
.more-tip-detail p{max-width:900px;margin:0 0 9px;color:#44566b;font-size:13px;line-height:1.65}
.tip-steps{max-width:900px;margin:0 0 12px;color:#44566b;font-size:13px;line-height:1.65}.tip-steps>b{font-size:12px;color:#30455d}.tip-steps ol{margin:6px 0 0;padding-left:22px}.tip-steps li{padding-left:3px;margin:0 0 6px;overflow-wrap:anywhere}.tip-example{color:var(--text)!important}
.more-tip-detail p b{display:inline-block;min-width:56px;margin-right:8px;color:#30455d;font-size:12px}.more-tip-detail .tip-note{color:#617084}.tip-links{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}.more-tip-detail .tip-discussion{margin-top:9px;padding:3px 0;border:0;background:transparent;color:#718298;font-size:11px;text-align:left}
.more-page button:focus-visible,.more-tip summary:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media(max-width:700px){.more-section-heading{align-items:flex-start;flex-direction:column;gap:5px}.more-tip summary{grid-template-columns:8px minmax(0,1fr);align-items:start;gap:4px 8px;padding:12px 0}.more-tip summary strong,.more-tip summary span{grid-column:2}.more-tip summary .tip-meta{text-align:left}}
</style>
