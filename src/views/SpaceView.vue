<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { spaceItems, formatBytes } from '../utils/space-summary.mjs'
const props = defineProps({ categories: { type: Array, default: () => [] }, drive: String, ready: Boolean, partial: Boolean, capacitySnapshot: { type: Object, default: null } })
const emit = defineEmits(['back', 'feature', 'inspect', 'capacity-done'])
const busy = ref(false)
const progress = ref(null)
const scanId = ref('')
const mode = ref(props.capacitySnapshot ? 'disk' : 'quick')
const selectedDirectory = ref(null)
const api = window.trashVoidAPI
const capacityRows = computed(() => mode.value === 'largest' ? props.capacitySnapshot?.largestFiles || [] : selectedDirectory.value?.children || props.capacitySnapshot?.roots || [])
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
onBeforeUnmount(() => { stopCapacity(); stopProgress?.() })
const filter = ref('all')
const limit = ref(30)
const items = computed(() => spaceItems(props.categories).filter(item => filter.value === 'all' ||
  (filter.value === 'software' ? item.category === 'apps' : item.category !== 'apps')))
async function locate(item) {
  try { await window.trashVoidAPI?.showItemInFolder(item.path) } catch { ElMessage.error('无法打开这个位置。') }
}
</script>
<template>
  <main class="space-page">
    <header><div><h1>{{ drive }} 空间去哪了？</h1><p>先看占用最多的内容，再决定保留、清理或迁移。</p></div><el-button :disabled="busy" @click="$emit('back')">返回主页</el-button></header>
    <section class="capacity-panel" aria-label="完整磁盘容量统计">
      <div class="capacity-heading"><div><strong>完整统计本盘</strong><p>遍历全盘可读文件，不设目录数量或单目录时间上限。只读取文件属性。</p></div><el-button type="primary" :disabled="busy" @click="startCapacity">{{ capacitySnapshot ? '重新完整统计' : '开始完整统计' }}</el-button></div>
      <div v-if="busy" role="status">
        <el-progress :percentage="100" :indeterminate="true" :show-text="false" />
        <p>已检查 {{ Number(progress.files || 0).toLocaleString() }} 个文件、{{ Number(progress.directories || 0).toLocaleString() }} 个目录 · 已统计 {{ formatBytes(progress.bytes) }}<span v-if="progress.unreadable"> · {{ progress.unreadable }} 个位置无法读取</span></p>
        <el-button size="small" @click="stopCapacity">停止并保留已统计结果</el-button>
      </div>
      <template v-else-if="capacitySnapshot">
        <div class="capacity-totals"><div><small>系统报告已用空间</small><strong>{{ formatBytes(capacitySnapshot.drive.usedBytes) }}</strong></div><div><small>已统计文件容量</small><strong>{{ formatBytes(capacitySnapshot.bytes) }}</strong></div><div><small>系统报告剩余空间</small><strong>{{ formatBytes(capacitySnapshot.drive.freeBytes) }}</strong></div></div>
        <p>{{ capacitySnapshot.cancelled ? '本次已停止，以下不是完整结果。' : '已遍历本盘可读取的目录。' }} 共检查 {{ Number(capacitySnapshot.files).toLocaleString() }} 个文件，{{ capacitySnapshot.unreadable }} 个位置无法读取，跳过 {{ capacitySnapshot.linksSkipped }} 个链接，去除 {{ capacitySnapshot.duplicateLinks }} 个硬链接重复项。</p>
        <p class="space-note">统计时间：{{ new Date(capacitySnapshot.scannedAt).toLocaleString('zh-CN', { hour12: false }) }}。文件发生变化后可重新统计。</p>
        <details><summary>查看统计差额与无法读取的位置</summary><p>文件容量按逻辑字节统计，同一硬链接只计一次并归入首次发现的目录。它与系统占用可能因文件系统元数据、权限、压缩、稀疏文件及扫描期间的文件变化而不同。当前差额（系统已用减去文件容量）：{{ capacitySnapshot.usedSpaceDifference < 0 ? '−' : '' }}{{ formatBytes(Math.abs(capacitySnapshot.usedSpaceDifference)) }}。</p><p v-for="issue in capacitySnapshot.issues" :key="issue.path" class="capacity-issue">{{ issue.path }} · {{ issue.reason }}</p></details>
        <el-radio-group v-model="mode" class="capacity-modes" @change="limit = 30; selectedDirectory = null"><el-radio-button value="largest">最大的 50 个文件</el-radio-button><el-radio-button v-if="ready" value="quick">应用与快速扫描</el-radio-button></el-radio-group>
      </template>
    </section>
    <nav aria-label="空间整理功能">
      <el-button v-if="capacitySnapshot" :type="mode === 'disk' ? 'primary' : undefined" :disabled="busy" @click="mode = 'disk'; selectedDirectory = null; limit = 30">磁盘目录</el-button>
      <el-button :disabled="busy" @click="$emit('feature', 'software')">进入应用管理</el-button>
      <el-button :disabled="busy" @click="$emit('feature', 'duplicates')">查找重复文件</el-button>
      <el-button :disabled="busy" @click="$emit('feature', 'large')">深入查找大文件</el-button>
      <el-button :disabled="busy" @click="$emit('feature', 'reports')">导出分析报告</el-button>
    </nav>
    <template v-if="capacitySnapshot && mode !== 'quick'">
      <el-button v-if="selectedDirectory" size="small" @click="selectedDirectory = null; limit = 30">返回磁盘根目录</el-button>
      <h2 v-if="selectedDirectory">{{ selectedDirectory.name }}</h2>
      <article v-for="item in capacityRows.slice(0, limit)" :key="item.path" class="space-row">
        <div class="space-description"><strong>{{ item.name }}</strong><p>{{ item.summary }}</p><p v-if="item.files != null">包含 {{ Number(item.files).toLocaleString() }} 个文件{{ item.unreadable ? `，${item.unreadable} 个位置未读到` : '' }}</p><small>{{ item.path }}</small></div>
        <strong class="space-size">{{ item.unreadable && !item.files ? '无法读取' : `${item.unreadable ? '至少 ' : ''}${formatBytes(item.bytes)}` }}</strong>
        <div class="space-actions"><el-button v-if="item.children?.length" :disabled="busy" size="small" @click="selectedDirectory = item; limit = 30">查看下一级</el-button><el-button size="small" :disabled="busy" @click="$emit('inspect', item.path)">看用途</el-button><el-button size="small" @click="locate(item)">位置</el-button></div>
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
@media(max-width:700px){.space-page{padding:20px}.space-categories{grid-template-columns:repeat(2,1fr)}.space-row{flex-wrap:wrap}.space-description{flex-basis:70%}header{align-items:flex-start}}
</style>
