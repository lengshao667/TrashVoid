<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import AiExplainButton from '../components/AiExplainButton.vue'
defineProps({ drives: { type: Array, default: () => [] } })
defineEmits(['back'])
const api = window.trashVoidAPI
const query = ref('')
const drive = ref('')
const busy = ref(false)
const deleting = ref('')
const result = ref(null)
const status = ref('只搜索大文件（100 MB 以上）和大软件（500 MB 以上）')
const ascending = ref(false)
const kind = ref('')
const page = ref(1)
const filtered = computed(() => (result.value?.items || []).filter(i => !kind.value || i.kind === kind.value).slice().sort((a,b) => ascending.value ? (a.bytes ?? Infinity) - (b.bytes ?? Infinity) : (b.bytes ?? -1) - (a.bytes ?? -1)))
const visible = computed(() => filtered.value.slice((page.value - 1) * 50, page.value * 50))
const stop = api?.onSearchProgress(value => { status.value = `已检查 ${value.checked.toLocaleString()} 个文件，找到 ${value.found} 项` })
onBeforeUnmount(() => { stop?.(); api?.cancelSearch() })
function size(bytes) {
  if (bytes == null) return '大小未知'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (bytes >= 1024 && i < 4) { bytes /= 1024; i++ }
  return `${bytes.toFixed(i ? 1 : 0)} ${units[i]}`
}
async function search() {
  if (!query.value.trim() || busy.value) return
  busy.value = true; result.value = null; page.value = 1
  status.value = '正在识别软件并搜索文件…'
  try {
    if (!api) throw new Error('请在桌面版使用搜索')
    result.value = await api.searchLocal(query.value, drive.value)
    status.value = `找到 ${result.value.items.length} 项，已检查 ${result.value.checked.toLocaleString()} 个文件`
  } catch (error) { status.value = error.message }
  finally { busy.value = false }
}
async function remove(item) {
  try {
    await ElMessageBox.confirm(`${item.plainSummary || ''}\n${item.path}\n确认将此文件移入回收站？`, '确认删除', { confirmButtonText: '移入回收站', cancelButtonText: '保留', type: 'warning' })
    deleting.value = item.id
    await api.trashSearch(item.id)
    result.value.items = result.value.items.filter(i => i.id !== item.id)
    page.value = Math.min(page.value, Math.max(1, Math.ceil(filtered.value.length / 50)))
    ElMessage.success('已移入回收站，可在回收站恢复')
  } catch (error) { if (error !== 'cancel' && error !== 'close') ElMessage.error(error.message || '操作失败') }
  finally { deleting.value = '' }
}
async function locate(item) {
  try { await api.showItemInFolder(item.path) } catch { ElMessage.error('无法打开位置，文件可能已移动') }
}
</script>

<template>
  <main class="search-page">
    <header><h1>搜索软件和文件</h1><el-button @click="$emit('back')">返回主页</el-button></header>
    <form @submit.prevent="search">
      <el-input v-model="query" maxlength="200" placeholder="输入名称或路径，例如：微信、.zip、旅行" clearable :disabled="busy" />
      <el-select v-model="drive" :disabled="busy" aria-label="搜索范围"><el-option label="所有磁盘" value="" /><el-option v-for="d in drives" :key="d.letter" :label="d.letter" :value="d.letter" /></el-select>
      <el-button type="primary" native-type="submit" :loading="busy">搜索</el-button>
      <el-button v-if="busy" @click="api.cancelSearch()">停止</el-button>
    </form>
    <p role="status">{{ status }}</p>
    <el-progress v-if="busy" :percentage="100" :indeterminate="true" :show-text="false" />
    <p v-if="result?.partial" class="notice">仅展示部分结果：搜索已停止、达到 2 分钟 / 2000 项上限，或有 {{ result.unreadable }} 个位置无法读取。可缩小磁盘范围或输入更具体的名称。</p>
    <div class="filters"><el-select v-model="kind" @change="page = 1" aria-label="结果类型"><el-option label="全部结果" value=""/><el-option label="软件" value="software"/><el-option label="文件" value="file"/></el-select><el-button @click="ascending = !ascending; page = 1">大小：{{ ascending ? '从小到大' : '从大到小' }}</el-button></div>
    <article v-for="item in visible" :key="item.id">
      <AiExplainButton :path="item.path" />
      <div class="details"><strong>{{ item.name }}</strong><span class="size">{{ item.sizePartial ? '约 ' : '' }}{{ size(item.bytes) }} · {{ item.kind === 'software' ? '软件' : '文件' }}</span><div class="path">{{ item.path }}</div><p>{{ item.plainSummary || item.what || '暂时无法确认用途，建议先打开位置查看。' }}</p></div>
      <div class="actions"><el-button @click="locate(item)">打开位置</el-button><el-button v-if="item.kind === 'software'" @click="api.openUninstallSettings()">卸载软件</el-button><el-button v-else type="danger" plain :disabled="!item.canDelete || !!deleting" :loading="deleting === item.id" @click="remove(item)">{{ item.canDelete ? '移入回收站' : '已保护' }}</el-button></div>
    </article>
    <el-empty v-if="result && !filtered.length" description="没有匹配结果，试试名称的一部分" />
    <el-pagination v-if="filtered.length > 50" v-model:current-page="page" :page-size="50" :total="filtered.length" layout="prev, pager, next, total" />
  </main>
</template>
<style scoped>
.search-page{max-width:1120px;margin:auto;padding:32px;color:#18324b}header,form,.filters{display:flex;align-items:center;gap:14px;margin-bottom:20px}header{justify-content:space-between}h1{font-size:24px}form .el-input{flex:1} .el-select{width:150px;flex-shrink:0}article{display:flex;align-items:center;gap:20px;padding:20px 0;border-bottom:1px solid #e0e9ef}.details{flex:1;min-width:0}.size{margin-left:16px;color:#607890}.path{overflow-wrap:anywhere;color:#6b8194;font-size:13px;margin-top:8px}p{font-size:14px;color:#607890}.notice{background:#fff5dc;padding:12px;border-radius:8px}.actions{display:flex;gap:8px;flex-wrap:wrap}@media(max-width:720px){form,article{flex-wrap:wrap}.details{flex-basis:100%}}
</style>
