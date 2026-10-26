<script setup>
import { computed, h, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import { formatBytes } from '../utils/space-summary.mjs'
import FileActionMenu from './FileActionMenu.vue'
import { confirmFileTrash, notifyTrashed } from '../utils/file-actions.mjs'
import { FILE_TRASH_LABEL } from '../utils/file-action-copy.mjs'
const props = defineProps({ preview: { type: Object, required: true } })
const emit = defineEmits(['busy', 'changed', 'rescan'])
const api = window.trashVoidAPI
const selected = ref([]), cleaning = ref(false), result = ref(null), error = ref(''), consumed = ref(false), progress = ref(null)
const confirming = ref(false), deletingId = ref(''), operationCount = ref(0)
let disposed = false
const eligible = computed(() => props.preview.items.filter(item => item.selectable).length)
const page = ref(1), PAGE_SIZE = 50
const visibleItems = computed(() => props.preview.items.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE))
watch(() => props.preview.token, () => { selected.value = []; result.value = null; error.value = ''; consumed.value = false; progress.value = null; page.value = 1 })
const stop = api?.onResidueProgress?.(value => { if (cleaning.value && value.token === props.preview.token) progress.value = value })
onBeforeUnmount(() => { disposed = true; stop?.() })
async function clean(ids = [...selected.value], single = false) {
  if (disposed || !ids.length || !props.preview.token || cleaning.value || confirming.value || consumed.value) return
  const token = props.preview.token
  const chosen = props.preview.items.filter(item => ids.includes(item.id))
  if (chosen.length !== ids.length || chosen.some(item => !item.selectable || (single && item.kind !== 'file'))) return
  const files = chosen.filter(item => item.kind === 'file').length
  const settings = chosen.length - files
  const changes = [files ? `将把 ${files} 个文件放入回收站` : '', settings ? `备份后移除 ${settings} 条失效的软件设置记录` : ''].filter(Boolean).join('，')
  confirming.value = true
  try {
    if (single) {
      if (!await confirmFileTrash(chosen[0], '本次核对的卸载残留将移入回收站，可在“清理恢复记录”中还原。')) return
    } else {
      await ElMessageBox.confirm(h('div', { style: { maxHeight: '45vh', overflowY: 'auto', overflowWrap: 'anywhere' } }, [
        h('p', changes + '。可在“清理恢复记录”中还原。'),
        ...chosen.map(item => h('p', { style: { whiteSpace: 'pre-wrap', fontSize: '12px' } }, item.name + '\n' + item.target))
      ]), '确认清理所选残留', { type: 'warning', confirmButtonText: '确认清理', cancelButtonText: '取消', closeOnClickModal: false })
    }
  } catch { return }
  finally { confirming.value = false }
  if (disposed || token !== props.preview.token || cleaning.value || consumed.value) return
  deletingId.value = single ? ids[0] : ''; operationCount.value = chosen.length
  cleaning.value = true; emit('busy', true); error.value = ''; consumed.value = true
  try {
    result.value = await api.cleanUninstallResidue(token, ids)
    selected.value = []; emit('changed')
  } catch (e) { error.value = String(e.message || '残留处理未完成。').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') }
  finally { cleaning.value = false; deletingId.value = ''; emit('busy', false) }
  if (single && result.value?.cleaned && !result.value.warning) {
    const backupId = result.value.backupId
    notifyTrashed({ count: result.value.cleaned, openRecovery: () => window.dispatchEvent(new CustomEvent('trashvoid-open-recovery', { detail: { id: backupId } })) })
    emit('rescan')
  }
}
function openRecovery() { window.dispatchEvent(new CustomEvent('trashvoid-open-recovery', { detail: { id: result.value?.backupId } })) }
</script>

<template>
  <section class="residue-panel">
    <p v-if="preview.partial" role="status">本次目录检查不完整，只显示已核对到的内容。未列出的文件未纳入处理。</p>
    <p>共 {{ preview.items.length }} 项，{{ eligible }} 项可选择。请勾选确认不再需要的内容，每次最多 100 项。</p>
    <details v-if="preview.warnings?.length" class="residue-warnings"><summary>查看 {{ preview.warnings.length }} 条检查说明</summary><p v-for="warning in preview.warnings" :key="warning">{{ warning }}</p></details>
    <el-checkbox-group v-model="selected" :max="100" class="residue-table data-table">
      <div class="data-head"><span></span><span>名称 / 位置</span><span>类型</span><span>大小</span><span>说明</span><div class="residue-operation-heading"><span>操作</span>
        <div class="residue-actions">
          <FileActionMenu context="所选残留">
            <el-button v-if="!consumed" type="danger" plain :disabled="!selected.length || !preview.token || confirming || cleaning" :loading="cleaning && !deletingId" @click="clean()">清理所选（{{ selected.length }}）</el-button>
            <el-button :disabled="cleaning || confirming" @click="emit('rescan')">重新检查</el-button>
          </FileActionMenu>
        </div>
      </div></div>
      <div v-for="item in visibleItems" :key="item.id" class="data-row">
        <div class="residue-select"><el-checkbox :value="item.id" :aria-label="'选择 ' + item.name" :disabled="!item.selectable || cleaning || confirming || consumed" /></div>
        <div class="data-cell"><strong class="data-title" :title="item.name">{{ item.name }}</strong><span class="data-subtitle" :title="item.target">{{ item.target }}</span></div>
        <span>{{ item.kind === 'file' ? '文件' : '设置记录' }}</span>
        <span class="data-size">{{ item.kind === 'file' ? formatBytes(item.bytes) : '—' }}</span>
        <span class="data-cell residue-reason">{{ item.reason }}</span>
        <div class="residue-delete"><FileActionMenu v-if="item.kind === 'file'" :context="item.name"><el-button size="small" type="danger" plain :aria-label="'删除 ' + item.name" :title="item.selectable ? '确认后移入回收站' : item.reason" :disabled="!item.selectable || !preview.token || confirming || cleaning || consumed" :loading="deletingId === item.id" @click="clean([item.id], true)">{{ FILE_TRASH_LABEL }}</el-button></FileActionMenu><span v-else>—</span></div>
      </div>
      <p v-if="!preview.items.length" class="data-empty">没有可列出的残留。</p>
    </el-checkbox-group>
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
.residue-table.el-checkbox-group{font-size:13px;line-height:1.55}
.residue-panel{font-size:13px;line-height:1.55}.residue-table{--data-columns:32px minmax(200px,1.3fr) 65px 84px minmax(190px,1.4fr) 64px;--data-min-width:810px;border:0;border-radius:0;background:transparent;overflow-x:auto}.residue-select{display:flex;align-items:center;justify-content:center}.residue-delete{display:flex;align-items:center;justify-content:flex-end}.residue-delete>span{color:var(--muted)}.residue-reason{font-size:12px;color:#53677a}.residue-warnings{color:#956315;margin-bottom:12px}.residue-warnings summary,.residue-outcome summary{cursor:pointer}.residue-operation-heading{display:flex;flex-direction:column;align-items:flex-end;gap:6px}.residue-actions{display:flex;justify-content:flex-end}.residue-note{font-size:12px;color:var(--muted)}.residue-error{color:#ae4653}.residue-outcome{margin-top:12px;padding:12px 0;border-top:1px solid var(--line)}
</style>
