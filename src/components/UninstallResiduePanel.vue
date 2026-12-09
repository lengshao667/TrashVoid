<script setup>
import { computed, h, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import { formatBytes } from '../utils/space-summary.mjs'
import FileActionMenu from './FileActionMenu.vue'
import LocalExplainButton from './LocalExplainButton.vue'
import { locatePath } from '../utils/file-actions.mjs'
const props = defineProps({ preview: { type: Object, required: true }, compact: Boolean })
const emit = defineEmits(['busy', 'changed', 'rescan'])
const api = window.trashVoidAPI
const selected = ref([]), cleaning = ref(false), result = ref(null), error = ref(''), consumed = ref(false), progress = ref(null)
const confirming = ref(false), operationCount = ref(0)
let disposed = false
const eligible = computed(() => props.preview.items.filter(item => item.selectable).length)
const page = ref(1), PAGE_SIZE = 50
const visibleItems = computed(() => props.preview.items.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE))
const detailId = ref(null)
const detailItem = computed(() => visibleItems.value.find(item => item.id === detailId.value))
watch([page, () => props.preview], () => { detailId.value = null })
const selectedBytes = computed(() => props.preview.items.filter(item => selected.value.includes(item.id) && item.kind === 'file').reduce((sum, item) => sum + (item.bytes || 0), 0))
watch(() => props.preview.token, () => { selected.value = []; result.value = null; error.value = ''; consumed.value = false; progress.value = null; page.value = 1 })
const stop = api?.onResidueProgress?.(value => { if (cleaning.value && value.token === props.preview.token) progress.value = value })
onBeforeUnmount(() => { disposed = true; stop?.() })
async function clean(ids = [...selected.value]) {
  if (disposed || !ids.length || !props.preview.token || cleaning.value || confirming.value || consumed.value) return
  const token = props.preview.token
  const chosen = props.preview.items.filter(item => ids.includes(item.id))
  if (chosen.length !== ids.length || chosen.some(item => !item.selectable)) return
  const files = chosen.filter(item => item.kind === 'file').length
  const settings = chosen.length - files
  const changes = [files ? `将把 ${files} 个文件放入回收站` : '', settings ? `备份后移除 ${settings} 条失效的软件设置记录` : ''].filter(Boolean).join('，')
  confirming.value = true
  try {
    await ElMessageBox.confirm(h('div', { style: { maxHeight: '45vh', overflowY: 'auto', overflowWrap: 'anywhere' } }, [
      h('p', changes + '。可在“清理恢复记录”中还原。'),
      ...chosen.map(item => h('p', { style: { whiteSpace: 'pre-wrap', fontSize: '12px' } }, item.name + '\n' + item.target))
    ]), '确认清理所选残留', { type: 'warning', confirmButtonText: '确认清理', cancelButtonText: '取消', closeOnClickModal: false })
  } catch { return }
  finally { confirming.value = false }
  if (disposed || token !== props.preview.token || cleaning.value || consumed.value) return
  operationCount.value = chosen.length
  cleaning.value = true; emit('busy', true); error.value = ''; consumed.value = true
  try {
    result.value = await api.cleanUninstallResidue(token, ids)
    selected.value = []; emit('changed')
  } catch (e) { error.value = String(e.message || '残留处理未完成。').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') }
  finally { cleaning.value = false; emit('busy', false) }
  /* Files moved to the recycle bin must leave the list right away, so re-check the folder after every successful run. */
  if (result.value?.cleaned && !result.value.warning) emit('rescan')
}
function openRecovery() { window.dispatchEvent(new CustomEvent('trashvoid-open-recovery', { detail: { id: result.value?.backupId } })) }
</script>

<template>
  <section class="residue-panel" :class="{ 'residue-compact': compact }">
    <p v-if="preview.partial" role="status">本次目录检查不完整，只显示已核对到的内容。未列出的文件未纳入处理。</p>
    <p v-if="preview.items.length" class="residue-summary">共 {{ preview.items.length }} 项 · {{ eligible }} 项可选<span v-if="!compact || eligible > 100">（每次最多 100 项）</span></p>
    <details v-if="preview.warnings?.length" class="residue-warnings"><summary>查看 {{ preview.warnings.length }} 条检查说明</summary><p v-for="warning in preview.warnings" :key="warning">{{ warning }}</p></details>
    <div class="residue-browse" :class="{ 'has-item-detail': compact && detailItem }">
    <el-checkbox-group v-model="selected" :max="100" class="residue-table residue-list">
      <div v-for="item in visibleItems" :key="item.id" class="residue-row">
        <el-checkbox :value="item.id" :aria-label="'选择 ' + item.name" :disabled="!item.selectable || cleaning || confirming || consumed" />
        <div class="residue-main">
          <div class="residue-name">
            <button v-if="compact" class="residue-item-link" type="button" :aria-pressed="detailId === item.id" :title="item.name" @click="detailId = detailId === item.id ? null : item.id">{{ item.name }}</button>
            <strong v-else :title="item.name">{{ item.name }}</strong>
            <span v-if="!compact || item.kind !== 'file'" class="residue-kind">{{ item.kind === 'file' ? '文件' : '设置记录' }}</span>
            <span class="residue-size">{{ item.kind === 'file' ? formatBytes(item.bytes) : '—' }}</span>
          </div>
          <span v-if="compact && !item.selectable" class="residue-retained">保留</span>
          <template v-if="!compact">
            <div class="residue-path" :title="item.target">{{ item.target }}</div>
            <div class="residue-reason" :title="item.reason">{{ item.reason }}</div>
          </template>
        </div>
        <div v-if="!compact" class="residue-delete"><FileActionMenu v-if="item.kind === 'file'" :context="item.name"><el-button size="small" @click="locatePath(item.target)">位置</el-button><LocalExplainButton size="small" :path="item.target" label="识别" :bytes="item.bytes" :bytes-partial="item.partial" /></FileActionMenu><span v-else>—</span></div>
      </div>
      <p v-if="!preview.items.length" class="data-empty">没有可列出的残留。</p>
    </el-checkbox-group>
    <section v-if="compact && detailItem" :key="detailItem.id" class="residue-selected-detail" aria-label="当前残留项目详情">
      <header><h3>{{ detailItem.name }}</h3><el-button size="small" text @click="detailId = null">收起详情</el-button></header>
      <p class="residue-path">{{ detailItem.target }}</p>
      <p class="residue-reason">{{ detailItem.reason }}</p>
      <div v-if="detailItem.kind === 'file'" class="residue-detail-actions">
        <el-button size="small" @click="locatePath(detailItem.target)">位置</el-button>
        <LocalExplainButton size="small" :path="detailItem.target" label="识别" :bytes="detailItem.bytes" :bytes-partial="detailItem.partial" />
      </div>
    </section>
    </div>
    <div class="residue-bar">
      <span class="residue-count">已选 {{ selected.length }} 项 · {{ formatBytes(selectedBytes) }}</span>
      <div class="residue-actions">
        <el-button :disabled="cleaning || confirming" @click="emit('rescan')">重新检查</el-button>
        <el-button v-if="!consumed" type="danger" :disabled="!selected.length || !preview.token || confirming || cleaning" :loading="cleaning" @click="clean()">清理所选（{{ selected.length }}）</el-button>
      </div>
    </div>
    <el-pagination v-if="preview.items.length > PAGE_SIZE" v-model:current-page="page" small :page-size="PAGE_SIZE" :total="preview.items.length" layout="prev, pager, next" :disabled="cleaning || confirming" />
    <p v-if="error" class="residue-error" role="alert">{{ error }}</p>
    <p v-if="cleaning" role="status">正在保存恢复记录并处理：{{ progress?.completed || 0 }} / {{ progress?.total || operationCount }} {{ progress?.name || '' }}</p>
    <div v-if="result" class="residue-outcome">
      <p>已处理 {{ result.cleaned }} 项，{{ result.skipped }} 项未处理。</p>
      <p v-if="result.warning" class="residue-error">{{ result.warning }}</p>
      <details><summary>查看逐项结果</summary><p v-for="(item, index) in result.results" :key="index">{{ item.name }}：{{ item.message }}</p></details>
      <el-button size="small" @click="openRecovery">打开本次恢复记录</el-button>
    </div>
    <p class="residue-note">文件保留在系统回收站，清空后不能从这里恢复。软件设置的备份已加密保存在这台电脑上。</p>
  </section>
</template>

<style scoped>
.residue-table.el-checkbox-group{font-size:13px;line-height:1.55;display:block}
.residue-panel{font-size:13px;line-height:1.55}.residue-list{border:1px solid var(--line);border-radius:8px;overflow:hidden}.residue-row{display:grid;grid-template-columns:26px minmax(0,1fr) auto;gap:10px;align-items:center;padding:var(--row-pad) 12px;border-bottom:1px solid #f0f2f6}.residue-row:last-child{border-bottom:0}.residue-main{min-width:0}.residue-name{display:flex;align-items:baseline;gap:8px;min-width:0}.residue-name strong{font-weight:650;color:var(--label);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.residue-kind{flex:none;font-size:11px;color:#5f6d80;background:#f0f2f6;border-radius:4px;padding:1px 6px}.residue-size{margin-left:auto;flex:none;font-weight:650}.residue-path,.residue-reason{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11.5px;color:#8290a2}.residue-reason{font-size:12px;color:#53677a}.residue-delete{display:flex;align-items:center;justify-content:flex-end}.residue-delete>span{color:var(--muted)}.residue-bar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:10px;padding:8px 12px;background:#fbfcfe;border:1px solid var(--line);border-radius:8px}.residue-count{font-size:12px;color:var(--muted)}.residue-warnings{color:var(--text,#17243a);margin-bottom:12px}.residue-warnings summary,.residue-outcome summary{cursor:pointer}.residue-operation-heading{display:flex;flex-direction:column;align-items:flex-end;gap:6px}.residue-actions{display:flex;justify-content:flex-end}.residue-note{font-size:12px;color:var(--muted)}.residue-error{color:#ae4653}.residue-outcome{margin-top:12px;padding:12px 0;border-top:1px solid var(--line)}
</style>
<style scoped>
.residue-compact .residue-summary{margin:0 0 6px;color:var(--muted);font-size:12px}
.residue-compact{container-type:inline-size}
.residue-compact .residue-row{grid-template-columns:22px minmax(0,1fr)}
.residue-item-link{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border:0;background:none;padding:3px 0;font:inherit;text-align:left;color:var(--accent);cursor:pointer}
.residue-item-link[aria-pressed="true"]{font-weight:650}
.residue-item-link:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.residue-retained{font-size:11px;color:var(--muted)}
.residue-selected-detail{min-width:0;padding:12px;background:var(--panel-2);border-radius:8px}
.residue-selected-detail header{display:flex;align-items:start;justify-content:space-between;gap:4px}
.residue-selected-detail h3{margin:0;font-size:13px;overflow-wrap:anywhere}
.residue-selected-detail .residue-path,.residue-selected-detail .residue-reason{white-space:normal;overflow-wrap:anywhere;margin:8px 0}
.residue-detail-actions{display:flex;flex-wrap:wrap;gap:6px}
.residue-detail-actions :deep(.el-button){margin-left:0}
.residue-browse.has-item-detail{display:grid;gap:12px}
@container (min-width:470px){.residue-browse.has-item-detail{grid-template-columns:minmax(0,1fr) minmax(180px,.85fr);align-items:start}}
.residue-compact .residue-bar{flex-wrap:wrap;border:0;border-top:1px solid var(--line);border-radius:0;background:none;padding-inline:0}
.residue-compact .residue-actions{margin-left:auto;flex-wrap:wrap;gap:6px}
.residue-compact .residue-actions :deep(.el-button){margin-left:0}
</style>
