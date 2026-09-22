<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import AiExplainButton from '../components/AiExplainButton.vue'
import { spaceItems, formatBytes } from '../utils/space-summary.mjs'
const props = defineProps({ categories: { type: Array, default: () => [] }, drive: String, ready: Boolean, partial: Boolean, capacitySnapshot: { type: Object, default: null } })
const emit = defineEmits(['back', 'feature', 'inspect', 'capacity-done'])
const busy = ref(false)
const progress = ref(null)
const scanId = ref('')
const mode = ref(props.capacitySnapshot ? 'disk' : 'quick')
const selectedDirectory = ref(null)
const deletingAdvice = ref('')
const removedAdviceIds = ref([])
const api = window.trashVoidAPI
const aiBatch = ref({ open: false, id: '', busy: false, status: '', total: 0, completed: 0, results: [], error: '' })
const capacityRows = computed(() => selectedDirectory.value?.children || props.capacitySnapshot?.roots || [])
const stopProgress = api?.onCapacityProgress?.(value => { if (value.scanId === scanId.value) progress.value = value })
async function startCapacity() {
  if (busy.value) return
  if (!api?.scanCapacity) return ElMessage.info('请在桌面版统计磁盘容量。')
  busy.value = true; progress.value = { bytes: 0, files: 0, directories: 0, unreadable: 0 }
  scanId.value = crypto.randomUUID()
  selectedDirectory.value = null; limit.value = 30
  try {
    const result = await api.scanCapacity(props.drive, scanId.value)
    emit('capacity-done', result); mode.value = 'disk'
  } catch (error) { ElMessage.error(error.message || '统计未完成，请重试。') }
  finally { busy.value = false; scanId.value = '' }
}
function stopCapacity() { if (scanId.value) api?.cancelCapacity?.(scanId.value) }
async function openCapacityDirectory(item) {
  if (busy.value || !item?.hasChildren) return
  if (item.children?.length) {
    selectedDirectory.value = item
    limit.value = 30
    return
  }
  if (!api?.getCapacityChildren || !props.capacitySnapshot?.capacityToken) return ElMessage.info('当前统计没有可继续展开的目录。')
  busy.value = true
  try {
    const result = await api.getCapacityChildren(props.capacitySnapshot.capacityToken, item.path)
    selectedDirectory.value = { ...item, children: result.children || [], hasChildren: true }
    limit.value = 30
  } catch (error) { ElMessage.error(error.message || '目录展开失败，请重新统计。') }
  finally { busy.value = false }
}
onBeforeUnmount(() => { stopCapacity(); stopProgress?.() })
const filter = ref('all')
const limit = ref(30)
const items = computed(() => spaceItems(props.categories).filter(item => filter.value === 'all' ||
  (filter.value === 'software' ? item.category === 'apps' : item.category !== 'apps')))
const adviceGroups = computed(() => (props.capacitySnapshot?.advice?.groups || []).map(group => ({
  ...group,
  items: group.items.filter(item => !removedAdviceIds.value.includes(item.id))
})))
const expandedAdvice = ref(['priority', 'confirm-files'])
const adviceSections = computed(() => adviceGroups.value.flatMap(group => {
  if (group.key === 'confirm') {
    return [
      { key: 'confirm-files', groupKey: group.key, title: '大文件', note: '确认不用再删除的大文件。', items: group.items.filter(item => item.itemType !== 'app') },
      { key: 'confirm-apps', groupKey: group.key, title: '应用', note: '确认不用后通过系统或游戏平台卸载。', items: group.items.filter(item => item.itemType === 'app') }
    ]
  }
  return [{ key: group.key, groupKey: group.key, title: group.title, note: group.note, items: group.items }]
}))
const aiBatchCandidates = computed(() => {
  const seen = new Set()
  const source = [
    ...spaceItems(props.categories),
    ...(props.capacitySnapshot?.advice?.groups || []).flatMap(group => group.items || [])
  ]
  return source.filter(item => {
    const target = String(item.path || '')
    const summary = String(item.summary || item.purposeSummary || item.what || '')
    const key = target.toLowerCase()
    if (!target || seen.has(key) || !/用途暂未确认|用途未确认|无法确认用途|无法准确判断|用途不明|未知/u.test(summary)) return false
    if (/\\windows(?:\\|$)|\\programdata(?:\\|$)|\\system volume information(?:\\|$)/i.test(target)) return false
    seen.add(key)
    return true
  }).slice(0, 30)
})
const stopAiBatchProgress = api?.onAiBatchProgress?.(value => {
  if (!value || value.batchId !== aiBatch.value.id) return
  const next = { ...aiBatch.value, status: value.status, completed: Number(value.completed) || 0, total: Number(value.total) || aiBatch.value.total }
  if (value.status === 'item-completed' || value.status === 'item-failed') {
    next.results = [...next.results, value.status === 'item-completed'
      ? { path: value.path, status: 'completed', result: value.result }
      : { path: value.path, status: 'failed', error: value.error || 'AI 识别失败' }]
  }
  aiBatch.value = next
})
onBeforeUnmount(() => stopAiBatchProgress?.())
function toggleAdviceSection(key) {
  expandedAdvice.value = expandedAdvice.value.includes(key)
    ? expandedAdvice.value.filter(item => item !== key)
    : [...expandedAdvice.value, key]
}
async function startAiBatch() {
  if (aiBatch.value.busy || !api?.aiBatchAnalyze) return
  const candidates = aiBatchCandidates.value
  if (!candidates.length) return ElMessage.info('当前没有明显缺少用途说明的项目。')
  try {
    const config = await api.aiSettings?.()
    if (!config?.enabled) return ElMessage.info('请在设置 → 智能解释中配置并启用 API。')
    await ElMessageBox.confirm(
      `将按顺序分析 ${candidates.length} 个本地规则暂未确认用途的项目。只发送文件类型、公开名称线索和匿名统计，不发送文件正文；分析可能消耗 API 额度。`,
      'AI 批量识别',
      { confirmButtonText: '开始识别', cancelButtonText: '取消' }
    )
  } catch { return }
  const batchId = globalThis.crypto?.randomUUID?.() || `ai-batch-${Date.now()}`
  aiBatch.value = { open: true, id: batchId, busy: true, status: 'started', total: candidates.length, completed: 0, results: [], error: '' }
  try {
    const result = await api.aiBatchAnalyze(batchId, candidates.map(item => item.path))
    aiBatch.value = { ...aiBatch.value, busy: false, status: result.status, total: result.total, completed: result.completed, results: result.results || [] }
  } catch (error) {
    aiBatch.value = { ...aiBatch.value, busy: false, status: 'failed', error: error.message || 'AI 批量识别失败' }
  }
}
async function cancelAiBatch() {
  if (!aiBatch.value.busy || !api?.aiCancelBatch) return
  await api.aiCancelBatch(aiBatch.value.id)
}
watch(() => props.capacitySnapshot?.adviceToken, () => {
  removedAdviceIds.value = []
  expandedAdvice.value = ['priority', 'confirm-files']
})
async function locate(item) {
  try { await window.trashVoidAPI?.showItemInFolder(item.path) } catch { ElMessage.error('无法打开这个位置。') }
}
async function trashAdvice(item) {
  if (!api?.trashSpaceAdvice || !props.capacitySnapshot?.adviceToken || deletingAdvice.value) return
  try {
    await ElMessageBox.confirm(
      item.group === 'priority'
        ? item.name + '\n' + item.impact + '\n确认移入回收站？'
        : item.name + '\n只有确认不再需要时才应删除。文件会先进入回收站。',
      item.group === 'priority' ? '确认清理安装文件' : '确认不再需要',
      { type: 'warning', confirmButtonText: '移入回收站', cancelButtonText: '保留' }
    )
  } catch { return }
  deletingAdvice.value = item.id
  try {
    await api.trashSpaceAdvice(props.capacitySnapshot.adviceToken, item.id)
    removedAdviceIds.value.push(item.id)
    ElMessage.success('已移入回收站，需要时可以恢复。')
  } catch (error) {
    ElMessage.error(error.message || '没有移动这个文件，请重新完整统计后再试。')
  } finally {
    deletingAdvice.value = ''
  }
}
async function uninstallAdvice(item) {
  try { await navigator.clipboard?.writeText(item.name) } catch {}
  try {
    await ElMessageBox.alert(
      '已复制“' + item.name + '”。打开 Windows 应用管理后搜索该名称，确认不用再卸载。',
      '应用名称已复制',
      { type: 'info', confirmButtonText: '打开卸载设置' }
    )
  } catch {}
  await api?.openUninstallSettings?.()
}
</script>
<template>
  <main class="space-page">
    <header><div><h1>{{ drive }} 空间去哪了？</h1><p>先看占用最多的内容，再决定保留、清理或迁移。</p></div><el-button :disabled="busy" @click="$emit('back')">返回主页</el-button></header>
    <section class="capacity-panel" aria-label="完整磁盘容量统计">
      <div class="capacity-heading"><div><strong>完整统计本盘</strong><p>遍历全盘可读文件，不设目录数量或单目录时间上限。只读取文件属性。</p></div><el-button type="primary" :disabled="busy" @click="startCapacity">{{ capacitySnapshot ? '重新完整统计' : '开始完整统计' }}</el-button></div>
      <div v-if="busy" role="status">
        <el-progress :percentage="100" :indeterminate="true" :show-text="false" />
        <p>{{ progress.phase || '正在读取文件信息' }}：已检查 {{ Number(progress.files || 0).toLocaleString() }} 个文件、{{ Number(progress.directories || 0).toLocaleString() }} 个目录 · 已统计 {{ formatBytes(progress.bytes) }}<span v-if="progress.unreadable"> · {{ progress.unreadable }} 个位置无法读取</span></p>
        <el-button size="small" @click="stopCapacity">停止并保留已统计结果</el-button>
      </div>
      <template v-else-if="capacitySnapshot">
        <div class="capacity-totals"><div><small>系统报告已用空间</small><strong>{{ formatBytes(capacitySnapshot.drive.usedBytes) }}</strong></div><div><small>已统计文件容量</small><strong>{{ formatBytes(capacitySnapshot.bytes) }}</strong></div><div><small>系统报告剩余空间</small><strong>{{ formatBytes(capacitySnapshot.drive.freeBytes) }}</strong></div></div>
        <p>{{ capacitySnapshot.cancelled ? '本次已停止，以下不是完整结果。' : '已遍历本盘可读取的目录。' }} 共检查 {{ Number(capacitySnapshot.files).toLocaleString() }} 个文件，{{ capacitySnapshot.unreadable }} 个位置无法读取，跳过 {{ capacitySnapshot.linksSkipped }} 个链接，去除 {{ capacitySnapshot.duplicateLinks }} 个硬链接重复项。</p>
        <p class="space-note">统计时间：{{ new Date(capacitySnapshot.scannedAt).toLocaleString('zh-CN', { hour12: false }) }}。文件发生变化后可重新统计。</p>
        <details><summary>查看统计差额与无法读取的位置</summary><p>文件容量按逻辑字节统计，同一硬链接只计一次并归入首次发现的目录。它与系统占用可能因文件系统元数据、权限、压缩、稀疏文件及扫描期间的文件变化而不同。当前差额（系统已用减去文件容量）：{{ capacitySnapshot.usedSpaceDifference < 0 ? '−' : '' }}{{ formatBytes(Math.abs(capacitySnapshot.usedSpaceDifference)) }}。</p><p v-for="issue in capacitySnapshot.issues" :key="issue.path" class="capacity-issue">{{ issue.path }} · {{ issue.reason }}</p></details>
      </template>
    </section>
    <nav aria-label="空间整理功能">
      <el-button v-if="capacitySnapshot" :type="mode === 'disk' ? 'primary' : undefined" :disabled="busy" @click="mode = 'disk'; selectedDirectory = null; limit = 30">磁盘目录</el-button>
      <el-button v-if="capacitySnapshot && ready" :type="mode === 'quick' ? 'primary' : undefined" :disabled="busy" @click="mode = 'quick'; selectedDirectory = null; limit = 30">应用与快速扫描</el-button>
      <el-button :disabled="busy" @click="$emit('feature', 'software')">进入应用管理</el-button>
      <el-button :disabled="busy" @click="$emit('feature', 'duplicates')">查找重复文件</el-button>
      <el-button :disabled="busy" @click="$emit('feature', 'large')">深入查找大文件</el-button>
      <el-button :type="mode === 'advice' ? 'primary' : undefined" :disabled="busy || !capacitySnapshot?.advice" @click="mode = 'advice'; selectedDirectory = null">清除建议</el-button>
      <el-button v-if="capacitySnapshot && aiBatchCandidates.length" :disabled="busy || aiBatch.busy" @click="startAiBatch">AI 批量识别</el-button>
      <el-button :disabled="busy" @click="$emit('feature', 'reports')">导出分析报告</el-button>
    </nav>
    <el-dialog v-model="aiBatch.open" title="AI 批量识别" width="620px" :close-on-click-modal="false" :show-close="!aiBatch.busy">
      <p v-if="aiBatch.busy" class="batch-status">正在按顺序识别 {{ aiBatch.completed }} / {{ aiBatch.total }} 项；可以取消，已完成结果会保留。</p>
      <p v-else-if="aiBatch.status === 'cancelled'" class="batch-status">已取消本次批量识别，已完成的 {{ aiBatch.completed }} 项结果仍然保留。</p>
      <p v-else-if="aiBatch.error" class="batch-error">{{ aiBatch.error }}</p>
      <p v-else class="batch-status">已完成 {{ aiBatch.completed }} / {{ aiBatch.total }} 项。结果仅用于补充说明，不会自动删除或移动文件。</p>
      <el-progress v-if="aiBatch.total" :percentage="Math.round((aiBatch.completed / aiBatch.total) * 100)" :indeterminate="aiBatch.busy" :show-text="!aiBatch.busy" />
      <div v-if="aiBatch.results.length" class="batch-results">
        <article v-for="item in aiBatch.results" :key="item.path" :class="item.status === 'failed' ? 'batch-failed' : ''">
          <strong>{{ item.path }}</strong>
          <p v-if="item.status === 'completed'">{{ item.result?.text || '已完成识别' }}</p>
          <p v-else>{{ item.error }}</p>
        </article>
      </div>
      <template #footer>
        <el-button v-if="aiBatch.busy" @click="cancelAiBatch">取消批量识别</el-button>
        <el-button v-else type="primary" @click="aiBatch.open = false">知道了</el-button>
      </template>
    </el-dialog>
    <template v-if="capacitySnapshot && mode === 'advice'">
      <section class="advice-intro">
        <div><h2>清除建议</h2><p>这里只排列安装包、大文件、应用和系统内容；日常缓存仍在主页处理。</p></div>
        <p v-if="capacitySnapshot.cancelled || capacitySnapshot.partial" class="advice-partial">本次统计不完整，建议只代表已读取到的内容。</p>
      </section>
      <section v-for="section in adviceSections" :key="section.key" class="advice-group" :class="'advice-' + section.groupKey">
        <button type="button" class="advice-heading" :aria-expanded="expandedAdvice.includes(section.key)" @click="toggleAdviceSection(section.key)">
          <span class="advice-chevron" aria-hidden="true">{{ expandedAdvice.includes(section.key) ? '⌄' : '›' }}</span>
          <span class="advice-heading-main"><strong>{{ section.title }}</strong><small>{{ section.note }}</small></span>
          <b>{{ section.items.length }} 项 · {{ formatBytes(section.items.reduce((sum, item) => sum + (Number(item.bytes) || 0), 0)) }}</b>
        </button>
        <div v-if="expandedAdvice.includes(section.key)">
          <article v-for="item in section.items" :key="item.id" class="space-row advice-row">
            <div class="space-description">
              <div class="space-item-title"><strong>{{ item.name }}</strong><span>{{ item.subtype === 'installer' ? '安装包' : item.subtype === 'installer-review' ? '安装包待确认' : item.itemType === 'app' ? '应用' : item.subtype === 'system' ? '系统内容' : '大文件' }}</span></div>
              <p>{{ item.summary }}</p>
              <p class="advice-impact">{{ item.impact }}</p>
              <small :title="item.path">{{ item.path }}</small>
            </div>
            <strong class="space-size">{{ item.bytes == null ? '大小未知' : (item.sizePartial ? '至少 ' : '') + formatBytes(item.bytes) }}</strong>
            <div class="space-actions">
              <el-button v-if="item.path" size="small" @click="locate(item)">位置</el-button>
              <AiExplainButton v-if="item.path" :path="item.path" label="AI 进一步解释" />
              <el-button v-if="item.action === 'trash' || item.action === 'trash-after-confirm'" size="small" type="danger" plain :loading="deletingAdvice === item.id" :disabled="!!deletingAdvice" @click="trashAdvice(item)">{{ item.action === 'trash' ? '移入回收站' : '确认不用再删除' }}</el-button>
              <el-button v-else-if="item.action === 'uninstall'" size="small" @click="uninstallAdvice(item)">打开卸载设置</el-button>
              <span v-else class="advice-blocked">禁止删除</span>
            </div>
          </article>
          <el-empty v-if="!section.items.length" :description="section.key === 'priority' ? '没有发现明确的安装包或更新文件' : '本组没有项目'" />
        </div>
      </section>
    </template>
    <template v-else-if="capacitySnapshot && mode === 'disk'">
      <el-button v-if="selectedDirectory" size="small" @click="selectedDirectory = null; limit = 30">返回磁盘根目录</el-button>
      <h2 v-if="selectedDirectory">{{ selectedDirectory.name }}</h2>
      <article v-for="item in capacityRows.slice(0, limit)" :key="item.path" class="space-row">
        <div class="space-description"><strong>{{ item.name }}</strong><p>{{ item.summary }}</p><p v-if="item.files != null">包含 {{ Number(item.files).toLocaleString() }} 个文件{{ item.unreadable ? `，${item.unreadable} 个位置未读到` : '' }}</p><small>{{ item.path }}</small></div>
        <strong class="space-size">{{ item.unreadable && !item.files ? '无法读取' : `${item.unreadable ? '至少 ' : ''}${formatBytes(item.bytes)}` }}</strong>
        <div class="space-actions"><el-button v-if="item.children?.length || item.hasChildren" :disabled="busy" size="small" @click="openCapacityDirectory(item)">查看下一级</el-button><el-button size="small" :disabled="busy" @click="$emit('inspect', item.path)">看用途</el-button><el-button size="small" @click="locate(item)">位置</el-button></div>
      </article>
      <el-button v-if="capacityRows.length > limit" @click="limit += 30">显示更多</el-button>
    </template>
    <template v-else-if="ready">
      <div class="space-categories"><div v-for="category in categories" :key="category.key"><span>{{ category.name }}{{ category.partial ? '（部分统计）' : '' }}</span><strong>{{ formatBytes(Number(category.sizeGb || 0) * 1024 ** 3) }}</strong></div></div>
      <p class="space-note">{{ partial ? '部分目录未完整统计，以下为本次已识别的占用。' : '以下为本次扫描范围内的统计，按大小从大到小排列。' }} 应用总占用不等于可清理容量。</p>
      <details class="counting-note"><summary>为什么与其他清理软件的数字不同？</summary>
        <p>这里统计的是已识别的应用和文件夹占用；主页“一键清理”仅计算已匹配清理规则的低风险文件。</p>
        <p>应用文件夹可能同时包含游戏、数据或多个启动程序，同一目录在应用合计中只计一次。启动器放在磁盘根目录或公共目录时，仅显示启动文件大小；系统安装记录提供的容量会标为“系统登记”。</p>
        <p>部分目录有读取权限或扫描时限限制，未读到的内容不会冒充完整统计。文件移入同一磁盘的回收站后，空间通常仍被占用，永久删除后才释放。</p>
      </details>
      <div class="space-filters"><el-radio-group v-model="filter" @change="limit = 30"><el-radio-button value="all">全部</el-radio-button><el-radio-button value="software">应用</el-radio-button><el-radio-button value="folders">文件与文件夹</el-radio-button></el-radio-group></div>
      <article v-for="item in items.slice(0, limit)" :key="item.id" class="space-row">
        <div class="space-description"><div class="space-item-title"><strong>{{ item.name }}</strong><span>{{ item.categoryName }}</span></div>
          <p>{{ item.summary || '用途暂未确认，可以查看具体位置。' }}</p>
          <small :title="item.path">{{ item.path }}</small>
        </div>
        <strong class="space-size">{{ item.sizeUnknown ? '大小未知' : `${item.sizeScope === 'executable-only' ? '仅启动文件 ' : item.sizePartial ? '已统计至少 ' : ''}${formatBytes(item.bytes)}` }}</strong>
        <div class="space-actions"><el-button size="small" @click="$emit('inspect', item.path)">看用途与影响</el-button><el-button size="small" @click="locate(item)">位置</el-button></div>
      </article>
      <el-empty v-if="!items.length" description="本次未统计到这类内容" />
      <el-button v-if="items.length > limit" @click="limit += 30">显示更多</el-button>
    </template>
    <div v-else class="space-empty"><h2>还没有容量统计</h2><p>点击上方“开始完整统计”，即可查看本盘目录占用；主页扫描则侧重日常清理和应用归类。</p></div>
  </main>
</template>
<style scoped>
.capacity-panel{padding:22px;margin:22px 0;border:1px solid #cfe1ef;border-radius:16px;background:#fff}.capacity-heading{display:flex;justify-content:space-between;align-items:center;gap:16px}.capacity-heading p{margin-bottom:0;font-size:12px}.capacity-totals{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin:20px 0}.capacity-totals>div{display:flex;flex-direction:column;gap:6px}.capacity-totals strong{font-size:24px}.capacity-totals small{color:#63758b}.capacity-modes{margin-top:16px}.capacity-issue{overflow-wrap:anywhere;font-size:12px}.capacity-panel summary{font-size:12px;color:#3974a1;cursor:pointer}@media(max-width:700px){.capacity-totals{grid-template-columns:1fr}.capacity-heading{align-items:flex-start;flex-direction:column}}
.space-page{max-width:1140px;margin:auto;padding:32px;color:#17243a}header{display:flex;justify-content:space-between;align-items:center;gap:20px}h1{font-size:28px;margin:0}p{color:#63758b;line-height:1.7;font-size:14px}nav{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0 24px}.space-categories{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}.space-categories>div{display:flex;flex-direction:column;gap:7px;background:#fff;border:1px solid #e2eaf3;padding:18px;border-radius:13px}.space-categories span{color:#63758b;font-size:13px}.space-categories strong{font-size:23px}.space-note{font-size:12px}.space-row{display:flex;align-items:center;gap:22px;padding:20px 0;border-bottom:1px solid #dce5f0}.space-description{flex:1;min-width:0}.space-item-title{display:flex;align-items:center;gap:10px}.space-item-title strong{overflow-wrap:anywhere}.space-item-title span{font-size:11px;color:#467498;white-space:nowrap}.space-description p{margin:6px 0}.space-description small{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#7b8a9d}.space-size{white-space:nowrap}.space-actions{display:flex;gap:5px}.space-empty{text-align:center;padding:70px 0}.space-filters{margin:20px 0}
.advice-intro{display:flex;align-items:flex-start;justify-content:space-between;gap:20px;padding:18px 20px;margin-bottom:14px;border:1px solid #cfe1ef;border-radius:14px;background:#fff}.advice-intro h2{margin:0 0 5px}.advice-intro p{margin:0}.advice-partial{color:#a45d14}.advice-group{margin:14px 0 24px;padding:0 12px 12px;border:1px solid #dce6ef;border-left-width:5px;border-radius:14px;background:#fff}.advice-priority{border-left-color:#28ba91}.advice-confirm{border-left-color:#d39a31}.advice-forbidden{border-left-color:#c75b68}.advice-heading{width:100%;display:flex;align-items:center;gap:10px;padding:11px 10px;border:0;border-bottom:1px solid #cfeee2;border-radius:8px;background:#e9faf4;color:#177d69;text-align:left;font:inherit;cursor:pointer}.advice-heading:hover{background:#d9f5eb}.advice-heading:focus-visible{outline:3px solid #86c5ea;outline-offset:2px}.advice-chevron{width:16px;font-size:20px;line-height:1}.advice-heading-main{display:flex;align-items:baseline;gap:10px;min-width:0;flex:1}.advice-heading-main strong{font-size:15px;white-space:nowrap}.advice-heading-main small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#4c8d7e}.advice-heading>b{white-space:nowrap;font-size:12px;color:#287064}.advice-impact{color:#8a672c!important}.advice-blocked{padding:5px 9px;border-radius:7px;background:#f7e7e9;color:#a73949;font-size:12px;font-weight:700}.advice-row .space-actions{min-width:205px;justify-content:flex-end;flex-wrap:wrap}
.batch-status,.batch-error{line-height:1.7}.batch-error{color:#b93349}.batch-results{max-height:300px;margin-top:16px;overflow:auto}.batch-results article{padding:10px 0;border-top:1px solid #e5edf4}.batch-results strong{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px}.batch-results p{margin:5px 0 0;font-size:12px;line-height:1.6}.batch-results .batch-failed p{color:#b93349}
@media(max-width:700px){.space-page{padding:20px}.space-categories{grid-template-columns:repeat(2,1fr)}.space-row{flex-wrap:wrap}.space-description{flex-basis:70%}header{align-items:flex-start}}
</style>
