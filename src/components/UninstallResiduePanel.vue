<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import { formatBytes } from '../utils/space-summary.mjs'
const props = defineProps({ preview: { type: Object, required: true } })
const emit = defineEmits(['busy', 'changed', 'rescan'])
const api = window.trashVoidAPI
const selected = ref([]), cleaning = ref(false), result = ref(null), error = ref(''), consumed = ref(false), progress = ref(null)
const eligible = computed(() => props.preview.items.filter(item => item.selectable).length)
watch(() => props.preview.token, () => { selected.value = []; result.value = null; error.value = ''; consumed.value = false; progress.value = null })
const stop = api?.onResidueProgress?.(value => { if (cleaning.value && value.token === props.preview.token) progress.value = value })
onBeforeUnmount(() => stop?.())
async function clean() {
  if (!selected.value.length || cleaning.value || consumed.value) return
  const chosen = props.preview.items.filter(item => selected.value.includes(item.id))
  const files = chosen.filter(item => item.kind === 'file').length
  try {
    await ElMessageBox.confirm(`将把 ${files} 个文件放入回收站，并备份后移除 ${chosen.length - files} 条失效登记。可在“清理恢复记录”中还原。`, '确认清理所选残留', { type: 'warning', confirmButtonText: '确认清理', cancelButtonText: '保留' })
  } catch { return }
  cleaning.value = true; emit('busy', true); error.value = ''; consumed.value = true
  try {
    result.value = await api.cleanUninstallResidue(props.preview.token, [...selected.value])
    selected.value = []; emit('changed')
  } catch (e) { error.value = String(e.message || '残留处理未完成。').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') }
  finally { cleaning.value = false; emit('busy', false) }
}
function openRecovery() { window.dispatchEvent(new CustomEvent('trashvoid-open-recovery', { detail: { id: result.value?.backupId } })) }
</script>

<template>
  <section class="residue-panel">
    <p>共 {{ preview.items.length }} 项，{{ eligible }} 项可选择。请勾选确认不再需要的内容，每次最多 100 项。</p>
    <details v-if="preview.warnings?.length" class="residue-warnings"><summary>查看 {{ preview.warnings.length }} 条检查说明</summary><p v-for="warning in preview.warnings" :key="warning">{{ warning }}</p></details>
    <el-checkbox-group v-model="selected" :max="100" class="residue-table data-table">
      <div class="data-head"><span></span><span>名称 / 位置</span><span>类型</span><span>大小</span><span>说明</span></div>
      <div v-for="item in preview.items" :key="item.id" class="data-row">
        <div class="residue-select"><el-checkbox :value="item.id" :aria-label="'选择 ' + item.name" :disabled="!item.selectable || cleaning || consumed" /></div>
        <div class="data-cell"><strong class="data-title" :title="item.name">{{ item.name }}</strong><span class="data-subtitle" :title="item.target">{{ item.target }}</span></div>
        <span>{{ item.kind === 'file' ? '文件' : '登记项' }}</span>
        <span class="data-size">{{ item.kind === 'file' ? formatBytes(item.bytes) : '—' }}</span>
        <span class="data-cell residue-reason">{{ item.reason }}</span>
      </div>
      <p v-if="!preview.items.length" class="data-empty">没有可列出的残留。</p>
    </el-checkbox-group>
    <p v-if="error" class="residue-error" role="alert">{{ error }}</p>
    <p v-if="cleaning" role="status">正在保存恢复记录并处理：{{ progress?.completed || 0 }} / {{ progress?.total || selected.length }} {{ progress?.name || '' }}</p>
    <div v-if="result" class="residue-outcome">
      <p>已处理 {{ result.cleaned }} 项，{{ result.skipped }} 项未处理。</p>
      <p v-if="result.warning" class="residue-error">{{ result.warning }}</p>
      <details><summary>查看逐项结果</summary><p v-for="(item, index) in result.results" :key="index">{{ item.name }}：{{ item.message }}</p></details>
      <el-button size="small" @click="openRecovery">打开本次恢复记录</el-button>
    </div>
    <div class="residue-actions">
      <el-button v-if="!consumed" type="danger" plain :disabled="!selected.length || !preview.token" :loading="cleaning" @click="clean">清理所选（{{ selected.length }}）</el-button>
      <el-button :disabled="cleaning" @click="emit('rescan')">重新检查</el-button>
    </div>
    <p class="residue-note">文件保留在系统回收站，清空后不能从这里恢复。登记备份保存在本机加密恢复记录中。</p>
  </section>
</template>

<style scoped>
.residue-table.el-checkbox-group{font-size:13px;line-height:1.55}
.residue-panel{font-size:13px;line-height:1.55}.residue-table{--data-columns:32px minmax(220px,1.3fr) 65px 92px minmax(230px,1.4fr);--data-min-width:770px;max-height:370px;overflow:auto}.residue-select{display:flex;align-items:center;justify-content:center}.residue-reason{font-size:12px;color:#53677a}.residue-warnings{color:#956315;margin-bottom:12px}.residue-warnings summary,.residue-outcome summary{cursor:pointer}.residue-actions{display:flex;gap:8px;margin-top:14px}.residue-note{font-size:12px;color:var(--muted)}.residue-error{color:#ae4653}.residue-outcome{margin-top:12px;padding:10px;border:1px solid var(--line);border-radius:6px;background:#f6faf8}
</style>
