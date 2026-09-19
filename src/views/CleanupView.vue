<script setup>
import AiExplainButton from '../components/AiExplainButton.vue'
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import GuideCallout from '../components/GuideCallout.vue'
import TrashVoidMascot from '../components/TrashVoidMascot.vue'
import { summarizeCleanup, formatBytes, itemBytes } from '../utils/space-summary.mjs'

const props = defineProps({
  groups: { type: Array, required: true },
  scanTruncations: { type: Array, default: () => [] },
  ruleAudit: { type: Object, default: null },
  ruleError: { type: String, default: null },
  scanToken: { type: String, default: null },
  quickMode: { type: Boolean, default: false },
  guideActive: { type: Boolean, default: false },
  guideStep: { type: String, default: 'cleanup' }
})

const emit = defineEmits(['done', 'exclude', 'back', 'guide-next', 'guide-exit'])

const selected = ref([])
const quickDetails = ref(false)
const cautionOpen = ref(false)
const deleting = ref(false)
const errorMessage = ref('')
const riskFilter = ref('all')
const itemLimit = ref(40)
const bucketLimits = ref({})
function toggleBucket(bucket, checked) {
  const ids = new Set(bucket.items.map(item => item.id))
  selected.value = checked ? [...new Set([...selected.value, ...ids])] : selected.value.filter(id => !ids.has(id))
}
function bucketSelected(bucket) { return bucket.items.filter(item => selected.value.includes(item.id)).length }
const cleanupProgress = ref({ completed: 0, total: 0, name: '' })
const exclusionDialogOpen = ref(false)
const exclusions = ref([])
const exclusionsLoading = ref(false)
const explanationDialogOpen = ref(false)
const explanationItem = ref(null)
const desktopExclusionsAvailable = Boolean(window.trashVoidAPI?.addCleanupExclusion)
const isElectronRuntime = /Electron/i.test(navigator.userAgent)
let stopCleanupProgress = null

const riskOptions = [
  { value: 'all', label: '全部风险等级' },
  { value: 'safe', label: '低风险：放心删' },
  { value: 'caution', label: '需确认：看清楚再删' },
  { value: 'forbidden', label: '禁止清理：只读' }
]

const selectedItems = computed(() => {
  return props.groups
    .flatMap((g) => g.items)
    .filter((item) => selected.value.includes(item.id))
})

const selectedBytes = computed(() => selectedItems.value.reduce((sum, item) => sum + itemBytes(item), 0))
const safeItems = computed(() => props.groups
  .filter((group) => group.key === 'safe')
  .flatMap((group) => group.items))
const cleanupPercent = computed(() => {
  if (cleanupProgress.value.total <= 0) return 0
  return Math.min(100, Math.round((cleanupProgress.value.completed / cleanupProgress.value.total) * 100))
})

const selectableItems = computed(() => props.groups
  .filter((group) => group.key !== 'forbidden')
  .flatMap((group) => group.items))

const selectableIds = computed(() => selectableItems.value.map((item) => item.id))
const allSelected = computed(() => selectableIds.value.length > 0 && selectableIds.value.every((id) => selected.value.includes(id)))
const selectionIndeterminate = computed(() => selected.value.length > 0 && !allSelected.value)

function toggleAll(value) {
  selected.value = value ? [...selectableIds.value] : []
}

function selectSafe() {
  const safeIds = props.groups
    .filter((group) => group.key === 'safe')
    .flatMap((group) => group.items)
    .map((item) => item.id)
  selected.value = [...new Set([...selected.value, ...safeIds])]
}

function selectSafeFromGuide() {
  selectSafe()
  emit('guide-next', 'finish')
}

function clearSelection() {
  selected.value = []
}

onMounted(() => {
  if (props.quickMode) selectSafe()
  stopCleanupProgress = window.trashVoidAPI?.onCleanupProgress?.((progress) => {
    if (!deleting.value) return
    cleanupProgress.value = {
      completed: Number(progress?.completed) || 0,
      total: Number(progress?.total) || selectedItems.value.length,
      name: String(progress?.name || '')
    }
  })
})

onBeforeUnmount(() => stopCleanupProgress?.())

const visibleGroups = computed(() => {
  return props.groups
    .filter((group) => !props.quickMode || group.key === 'safe')
    .map((group) => {
      const filteredItems = riskFilter.value === 'all'
        ? group.items
        : group.items.filter((item) => (item.risk || group.key) === riskFilter.value)

      return {
        ...group,
        totalItems: filteredItems.length,
        items: filteredItems,
        buckets: summarizeCleanup([{ ...group, items: filteredItems }]).slice(0, itemLimit.value)
      }
    })
    .filter((group) => group.items.length > 0)
})

function loadMore() {
  itemLimit.value += 100
}

function openItemLocation(item) {
  if (item.path && window.trashVoidAPI?.showItemInFolder) {
    window.trashVoidAPI.showItemInFolder(item.path)
  }
}

function openExplanation(item) {
  explanationItem.value = item
  explanationDialogOpen.value = true
}

async function openExclusionManager() {
  exclusionDialogOpen.value = true
  exclusionsLoading.value = true
  try {
    exclusions.value = await window.trashVoidAPI.listCleanupExclusions()
  } catch {
    ElMessage.error('暂时无法读取忽略清单。')
  } finally {
    exclusionsLoading.value = false
  }
}

async function excludeItem(item) {
  try {
    await ElMessageBox.confirm(
      `以后扫描时不再显示“${item.name}”。你可以随时从“管理忽略项”恢复。`,
      '以后忽略这个项目',
      { type: 'warning', confirmButtonText: '加入忽略清单', cancelButtonText: '取消' }
    )
  } catch {
    return
  }

  try {
    exclusions.value = await window.trashVoidAPI.addCleanupExclusion(item.path)
    selected.value = selected.value.filter((id) => id !== item.id)
    emit('exclude', item.id)
    ElMessage.success('已加入忽略清单。')
  } catch {
    ElMessage.error('加入忽略清单失败，请稍后再试。')
  }
}

async function restoreExclusion(item) {
  try {
    exclusions.value = await window.trashVoidAPI.removeCleanupExclusion(item.path)
    ElMessage.success('已恢复，重新扫描后会再次显示。')
  } catch {
    ElMessage.error('恢复失败，请稍后再试。')
  }
}

function plainSummaryFor(item) {
  if (item.plainSummary) return item.plainSummary
  const what = String(item.what || '一个暂时无法确认来源的文件').replace(/[。；;，,\s]+$/u, '')
  const lead = what.startsWith('这是') ? what : `这是${what}`
  if (item.risk === 'safe') return `${lead}，建议删除；如果相关软件正在使用它，先关闭软件。`
  if (item.risk === 'forbidden') return `${lead}，不建议删除，否则可能影响电脑正常使用。`
  return `${lead}，不建议直接删除，先确认它是否还需要。`
}

function truncationReason(item) {
  if (item.reason === 'file-limit') return `已展示前 ${item.collected} 项，达到每条规则 ${item.maxEntries} 项的安全上限`
  return `已展示 ${item.collected} 项，扫描约 ${Math.round(item.maxScanMs / 1000)} 秒后停止`
}

async function submit() {
  errorMessage.value = ''

  const cautionCount = selectedItems.value.filter((item) => item.risk === 'caution').length
  let allowCaution = false

  if (cautionCount > 0) {
    try {
      await ElMessageBox.confirm(
        `你选择了 ${cautionCount} 个“看清楚再删”项目。请确认已经看过文件说明和位置，删除后它们会先进入回收站。`,
        '确认清理需确认项目',
        {
          type: 'warning',
          confirmButtonText: '确认放入回收站',
          cancelButtonText: '返回检查'
        }
      )
      allowCaution = true
    } catch {
      return
    }
  }

  if (!window.trashVoidAPI?.cleanup || !props.scanToken) {
    if (isElectronRuntime) {
      errorMessage.value = '桌面清理接口或扫描凭证不可用，请返回后重新扫描。'
      return
    }
    emit('done', {
      bytes: selectedBytes.value,
      count: selectedItems.value.length,
      results: selectedItems.value.map((item) => ({
        id: item.id,
        name: item.name,
        path: item.path,
        status: 'trashed',
        count: 1,
        bytes: itemBytes(item)
      }))
    })
    return
  }

  cleanupProgress.value = {
    completed: 0,
    total: selectedItems.value.length,
    name: ''
  }
  deleting.value = true
  try {
    const result = await window.trashVoidAPI.cleanup(props.scanToken, [...selected.value], allowCaution)

    if (result.status === 'expired') {
      errorMessage.value = '这份扫描结果已经过期，请返回重新扫描后再清理。'
      return
    }
    if (result.status === 'error' && !result.results?.length) {
      errorMessage.value = result.message || '清理没有完成，请稍后再试。'
      return
    }
    emit('done', {
      bytes: result.bytes,
      count: result.count,
      failed: result.failed || 0,
      results: Array.isArray(result.results) ? result.results : [],
      restoreToken: result.restoreToken || null,
      restoreCount: Number(result.restoreCount) || 0
    })
  } catch {
    errorMessage.value = '清理没有完成，请检查回收站权限后再试。'
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <main class="page cleanup-page">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">TV</span> TrashVoid</div>
      <div class="topbar-actions">
        <el-button text :disabled="deleting" @click="$emit('back')">返回空间清理</el-button>
      </div>
    </header>

    <section class="cleanup-body">
      <div class="cleanup-head">
        <div>
          <h1>{{ quickMode ? '一键安全清理' : '清理清单' }}</h1>
          <p class="muted">
            {{ quickMode ? '已经替你选好成熟规则确认的低风险缓存，确认后统一放入回收站。' : '每一项都先告诉你这是什么、删了会怎样，再决定勾不勾。' }}
          </p>
        </div>
        <div v-if="!quickMode" class="cleanup-head-actions">
          <el-button v-if="desktopExclusionsAvailable" @click="openExclusionManager">管理忽略项</el-button>
          <el-select v-model="riskFilter" class="risk-filter" aria-label="按危险程度筛选" placeholder="筛选风险等级">
            <el-option v-for="option in riskOptions" :key="option.value" :label="option.label" :value="option.value" />
          </el-select>
        </div>
      </div>

      <div class="risk-legend" aria-label="清理风险颜色">
        <span class="safe"><i></i>可放心清理</span>
        <span class="caution"><i></i>需要你确认</span>
        <span class="forbidden"><i></i>已保护</span>
        <small>相同用途合并说明，展开后可逐项检查大小和位置。</small>
      </div>

      <section v-if="scanTruncations.length" class="scan-limit-alert panel" role="status">
        <div class="scan-limit-title">
          <strong>本次仅展示部分清理结果</strong>
          <span>{{ scanTruncations.length }} 条规则达到扫描上限</span>
        </div>
        <p>未展示的文件不会在本次被选中或清理。重新扫描时磁盘状态不同，展示数量也可能变化。</p>
        <details>
          <summary>查看受影响的规则</summary>
          <div class="scan-limit-list">
            <div v-for="item in scanTruncations" :key="`${item.id}-${item.ruleRoot}`" class="scan-limit-item">
              <strong>{{ item.ruleLabel }}</strong>
              <span>{{ truncationReason(item) }}</span>
              <small>{{ item.ruleRoot }}</small>
            </div>
          </div>
        </details>
      </section>

      <section v-if="ruleError" class="scan-limit-alert rule-error-alert panel" role="alert">
        <div class="scan-limit-title">
          <strong>安全清理规则没有正常加载</strong>
          <span>已自动关闭对应清理入口</span>
        </div>
        <p>本次不会把未经规则确认的缓存或系统文件列为可清理项。请重新扫描；如果仍出现此提示，再更新或修复软件。</p>
        <details>
          <summary>查看技术原因</summary>
          <small>{{ ruleError }}</small>
        </details>
      </section>

      <p v-else-if="ruleAudit?.duplicateTargetCount" class="rule-audit-note" role="status">
        已自动合并 {{ ruleAudit.duplicateTargetCount }} 个指向同一位置的规则，文件不会重复统计或重复清理。
      </p>

      <section v-if="quickMode" class="quick-confirm panel">
        <div class="quick-confirm-mascot">
          <TrashVoidMascot
            :size="150"
            :state="deleting ? 'cleaning' : (errorMessage || ruleError) ? 'protected' : 'ready'"
          />
        </div>
        <div class="quick-confirm-count">
          <span>准备清理</span>
          <strong>{{ selected.length }} 项 · {{ formatBytes(selectedBytes) }}</strong>
        </div>
        <ul>
          <li><el-icon><CircleCheck /></el-icon> 只清理规则明确的缓存、日志和临时文件</li>
          <li><el-icon><Lock /></el-icon> 不碰个人文件、聊天记录、登录状态和系统核心内容</li>
          <li><el-icon><RefreshLeft /></el-icon> 清理项目会进入系统回收站，可在那里查看和尝试恢复</li>
        </ul>
        <button type="button" class="quick-detail-toggle" @click="quickDetails = !quickDetails">
          {{ quickDetails ? '收起清理明细' : `查看 ${safeItems.length} 项清理解释和位置` }}
        </button>
      </section>

      <el-dialog v-model="exclusionDialogOpen" title="忽略清单" width="620px">
        <p class="muted">这些项目不会出现在后续清理清单中。恢复后需要重新扫描。</p>
        <el-skeleton v-if="exclusionsLoading" :rows="3" animated />
        <el-empty v-else-if="exclusions.length === 0" description="还没有忽略任何项目" />
        <div v-else class="exclusion-list">
          <div v-for="item in exclusions" :key="item.path" class="exclusion-item">
            <span>{{ item.path }}</span>
            <el-button size="small" @click="restoreExclusion(item)">恢复显示</el-button>
          </div>
        </div>
      </el-dialog>

      <el-dialog v-model="explanationDialogOpen" title="用途与处理影响" width="560px">
        <template v-if="explanationItem">
          <h3 class="explanation-dialog-title">{{ explanationItem.name }}</h3>
          <p class="explanation-dialog-copy">{{ plainSummaryFor(explanationItem) }}</p>
          <AiExplainButton :path="explanationItem.path" />
          <div class="explanation-dialog-path">{{ explanationItem.path }}</div>
          <details v-if="explanationItem.ruleLabel || explanationItem.explanationEvidence?.length" class="explanation-dialog-evidence">
            <summary>查看判断依据</summary>
            <p v-if="explanationItem.ruleLabel">{{ explanationItem.ruleLabel }} · {{ explanationItem.ruleSource }}</p>
            <p v-if="explanationItem.explanationEvidence?.length">{{ explanationItem.explanationEvidence.join('、') }}</p>
          </details>
        </template>
      </el-dialog>

      <GuideCallout
        v-if="!quickMode && guideActive && guideStep === 'cleanup'"
        :step="4"
        title="先一键选择低风险项目"
        description="这里只会勾选明确的缓存、日志和临时文件，不会删除。你仍可以逐项查看大小、位置和删除影响。"
        action-label="一键选择低风险"
        @next="selectSafeFromGuide"
        @exit="$emit('guide-exit')"
      />
      <GuideCallout
        v-else-if="!quickMode && guideActive && guideStep === 'finish'"
        :step="4"
        title="新手演练完成"
        description="低风险项目已经选中。请先核对清单；只有你亲自点击底部“放入回收站”后，文件才会移动。"
        action-label="结束指引，自己操作"
        @next="$emit('guide-exit')"
        @exit="$emit('guide-exit')"
      />

      <div v-if="!quickMode" class="cleanup-tools">
        <div class="batch-tools panel">
          <div class="batch-title">
            <strong>批量选择</strong>
            <span class="muted">不用逐项勾选</span>
          </div>
          <el-checkbox
            :disabled="deleting"
            :model-value="allSelected"
            :indeterminate="selectionIndeterminate"
            @change="toggleAll"
          >
            全选可清理项
          </el-checkbox>
          <el-button size="small" :disabled="deleting" @click="guideActive ? selectSafeFromGuide() : selectSafe()">只选低风险</el-button>
          <el-button size="small" text :disabled="deleting" @click="clearSelection">清空选择</el-button>
        </div>
      </div>

      <footer class="cleanup-bar">
        <div v-if="deleting" class="cleanup-progress" aria-live="polite">
          <div class="cleanup-progress-head">
            <strong>正在放入回收站</strong>
            <span>{{ cleanupProgress.completed }} / {{ cleanupProgress.total }} 项 · {{ cleanupPercent }}%</span>
          </div>
          <el-progress :percentage="cleanupPercent" :stroke-width="8" :show-text="false" />
          <span class="cleanup-progress-file">
            {{ cleanupProgress.name ? `正在处理：${cleanupProgress.name}` : '正在准备清理…' }}
          </span>
        </div>
        <div v-else>
          <span class="bar-count">已选 {{ selected.length }} 项</span>
          <span class="bar-size">共 {{ formatBytes(selectedBytes) }}</span>
        </div>
        <button
          type="button"
          class="cleanup-submit"
          :disabled="selected.length === 0 || deleting"
          @click.stop="submit"
        >
          {{ deleting ? '正在放入回收站…' : quickMode ? '一键放入回收站' : '放入回收站' }}
        </button>
      </footer>

      <div v-if="!quickMode || quickDetails" class="zone-list">
        <section v-for="group in visibleGroups" :key="group.key" class="zone panel" :class="group.key">
          <div class="zone-head">
            <div>
              <h2>{{ group.title }}</h2>
              <span class="muted">{{ group.summary }}</span>
            </div>
            <button
              v-if="group.key === 'caution'"
              class="zone-toggle"
              @click="cautionOpen = !cautionOpen"
            >
              {{ cautionOpen ? '收起来' : '展开看看' }}
            </button>
            <span v-else-if="group.key === 'forbidden'" class="locked-label">只读</span>
          </div>

          <div v-if="group.key !== 'caution' || cautionOpen" class="zone-items">
            <div v-for="bucket in group.buckets" :key="bucket.key" class="purpose-bucket">
              <div class="bucket-heading">
                <el-checkbox v-if="bucket.risk !== 'forbidden'" :disabled="deleting" :model-value="bucketSelected(bucket) === bucket.items.length" :indeterminate="bucketSelected(bucket) > 0 && bucketSelected(bucket) < bucket.items.length" @change="toggleBucket(bucket, $event)">选择本组</el-checkbox>
                <strong>{{ bucket.name }}</strong><span>{{ formatBytes(bucket.bytes) }} · {{ bucket.items.length }} 项</span>
              </div>
              <p class="bucket-summary">{{ bucket.summary }}</p>
              <details><summary>查看文件和位置</summary>
            <el-checkbox-group v-model="selected">
              <div
                v-for="item in bucket.items.slice(0, bucketLimits[bucket.key] || 40)"
                :key="item.id"
                class="cleanup-item"
                :class="`risk-${item.risk || group.key}`"
              >
                <span class="risk-dot" aria-hidden="true"></span>
                <el-checkbox v-if="group.key !== 'forbidden'" :disabled="deleting" :value="item.id" class="item-check" />
                <span v-else class="lock-icon"><el-icon><Lock /></el-icon></span>
                <div class="item-main">
                  <div class="item-title-row">
                    <span class="item-name">{{ item.name }}</span>
                    <span class="item-size">{{ formatBytes(item.bytes ?? Number(item.sizeGb || 0) * 1024 ** 3) }}</span>
                    <button
                      type="button"
                      class="item-location"
                      @click.stop="openItemLocation(item)"
                    >
                      查找位置
                    </button>
                    <button type="button" class="item-location" @click.stop="openExplanation(item)">用途与影响</button>
                    <button
                      v-if="group.key !== 'forbidden' && desktopExclusionsAvailable"
                      type="button"
                      class="item-location"
                      :disabled="deleting"
                      @click.stop="excludeItem(item)"
                    >
                      以后忽略
                    </button>
                  </div>
                  <span class="bucket-path" :title="item.path">{{ item.path }}</span>
                </div>
              </div>
            </el-checkbox-group>
                <button v-if="bucket.items.length > (bucketLimits[bucket.key] || 40)" class="load-more" type="button" @click="bucketLimits[bucket.key] = (bucketLimits[bucket.key] || 40) + 100">显示本组更多文件</button>
              </details>
            </div>
            <button
              v-if="summarizeCleanup([group]).length > group.buckets.length"
              type="button"
              class="load-more"
              @click="loadMore"
            >
              显示更多用途分类
            </button>
          </div>
        </section>
      </div>
      <p v-if="visibleGroups.length === 0" class="empty-filter">没有符合当前风险筛选的项目。</p>
      <p v-if="errorMessage" class="cleanup-error">{{ errorMessage }}</p>
    </section>
  </main>
</template>

<style scoped>
.purpose-bucket{border-top:1px solid #e1eaf3;padding:16px 0}.bucket-heading{display:flex;align-items:center;gap:14px;flex-wrap:wrap}.bucket-heading strong{font-size:15px;flex:1;min-width:130px}.bucket-heading>span{font-size:13px;color:#63758b;white-space:nowrap}.bucket-summary{font-size:14px;line-height:1.7;margin:8px 0;color:#304861}.purpose-bucket summary{color:#286e9b;cursor:pointer;font-size:12px;padding:5px 0}.bucket-path{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:#6b7f94}.purpose-bucket details{min-width:0}
.cleanup-page {
  padding-bottom: 96px;
}

.cleanup-body {
  position: relative;
  z-index: 1;
  flex: 1;
  max-width: 880px;
  width: 100%;
  margin: 0 auto;
}

.cleanup-head h1 {
  margin: 0 0 8px;
  font-size: 32px;
}

.cleanup-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.cleanup-head p {
  margin: 0;
}

.risk-legend {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  margin-top: 14px;
  padding: 11px 14px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--panel);
  font-size: 12px;
}

.risk-legend span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 700;
}

.risk-legend i,
.risk-dot {
  width: 9px;
  height: 9px;
  flex-shrink: 0;
  border-radius: 50%;
}

.risk-legend .safe i,
.risk-safe .risk-dot { background: var(--green); }
.risk-legend .caution i,
.risk-caution .risk-dot { background: var(--amber); }
.risk-legend .forbidden i,
.risk-forbidden .risk-dot { background: var(--red); }

.risk-legend small {
  margin-left: auto;
  color: var(--muted);
}

.explanation-dialog-title {
  margin: 0 0 10px;
}

.explanation-dialog-copy {
  color: var(--text);
  line-height: 1.7;
}

.explanation-dialog-path {
  padding: 10px 12px;
  border-radius: 8px;
  background: #f1f5fa;
  color: var(--muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.explanation-dialog-evidence {
  margin-top: 14px;
  color: var(--muted);
  font-size: 12px;
}

.explanation-dialog-evidence summary {
  color: var(--blue);
  cursor: pointer;
}

.quick-confirm {
  display: grid;
  grid-template-columns: 150px minmax(150px, 0.55fr) minmax(300px, 1.2fr);
  gap: 18px 28px;
  margin-top: 18px;
  padding: 20px 22px;
  border-color: rgba(69, 240, 168, 0.4);
  background: linear-gradient(120deg, rgba(46, 214, 161, 0.1), #ffffff 68%);
}

.quick-confirm-mascot {
  display: grid;
  place-items: center;
  grid-row: 1 / span 2;
}

.quick-confirm-count {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 5px;
}

.quick-confirm-count span {
  color: var(--muted);
  font-size: 13px;
}

.quick-confirm-count strong {
  color: var(--green-soft);
  font-size: 24px;
}

.quick-confirm ul {
  display: flex;
  flex-direction: column;
  gap: 9px;
  margin: 0;
  padding: 0;
  list-style: none;
  color: var(--text);
  font-size: 13px;
}

.quick-confirm li {
  display: flex;
  align-items: center;
  gap: 8px;
}

.quick-confirm li .el-icon {
  flex-shrink: 0;
  color: var(--green);
}

.quick-detail-toggle {
  grid-column: 2 / -1;
  justify-self: start;
  padding: 0;
  border: 0;
  background: none;
  color: var(--green-soft);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.scan-limit-alert {
  margin-top: 16px;
  padding: 14px 16px;
  border-color: rgba(255, 194, 75, 0.48);
  background: rgba(255, 194, 75, 0.08);
}

.scan-limit-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.scan-limit-title strong,
.scan-limit-alert summary {
  color: var(--amber);
}

.scan-limit-alert p {
  margin: 7px 0 9px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.5;
}

.scan-limit-alert summary {
  cursor: pointer;
  font-size: 13px;
  font-weight: 700;
}

.scan-limit-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 10px;
}

.scan-limit-item {
  display: grid;
  grid-template-columns: minmax(140px, 0.7fr) minmax(220px, 1.3fr);
  gap: 3px 12px;
  padding: 9px 10px;
  border: 1px solid rgba(255, 194, 75, 0.2);
  border-radius: 8px;
  background: #f7f9fc;
  font-size: 12px;
}

.scan-limit-item small {
  grid-column: 1 / -1;
  overflow-wrap: anywhere;
  color: var(--muted);
}

.rule-error-alert {
  border-color: rgba(255, 91, 117, 0.5);
  background: rgba(255, 91, 117, 0.08);
}

.rule-error-alert .scan-limit-title strong,
.rule-error-alert summary {
  color: var(--danger);
}

.rule-error-alert small {
  display: block;
  margin-top: 8px;
  overflow-wrap: anywhere;
  color: var(--muted);
}

.rule-audit-note {
  margin: 12px 0 0;
  color: var(--muted);
  font-size: 12px;
}

.risk-filter {
  width: 190px;
  flex-shrink: 0;
}

.cleanup-head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.exclusion-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 360px;
  overflow: auto;
}

.exclusion-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
}

.exclusion-item span {
  overflow: hidden;
  color: var(--muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cleanup-tools {
  display: grid;
  grid-template-columns: 1fr;
  gap: 12px;
  margin-top: 18px;
}

.batch-tools,
.memory-summary {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 62px;
  padding: 11px 13px;
}

.batch-title,
.memory-summary > div:first-child {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-right: auto;
  white-space: nowrap;
}

.batch-title strong,
.memory-summary strong {
  color: var(--green-soft);
  font-size: 13px;
}

.batch-title span,
.memory-summary span {
  font-size: 12px;
}

.memory-summary {
  flex-wrap: wrap;
}

.memory-summary-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
}

.zone-list {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-top: 24px;
}

.zone {
  padding: 18px 20px;
}

.zone.safe {
  border-color: rgba(69, 240, 168, 0.42);
}

.zone.caution {
  border-color: rgba(255, 194, 75, 0.42);
}

.zone.forbidden {
  border-color: rgba(255, 92, 122, 0.45);
}

.zone-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.zone-head h2 {
  margin: 0 0 4px;
  font-size: 20px;
}

.zone-toggle {
  padding: 7px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #ffffff;
  color: var(--green-soft);
  cursor: pointer;
}

.locked-label {
  padding: 4px 8px;
  border: 1px solid rgba(255, 92, 122, 0.45);
  border-radius: 8px;
  color: var(--red);
  font-size: 12px;
}

.zone-items {
  margin-top: 14px;
}

.cleanup-item {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 13px 0;
  border-top: 1px solid #e7edf4;
  line-height: 1.5;
}

.cleanup-item .risk-dot {
  margin-top: 9px;
}

.cleanup-item:first-child {
  border-top: 0;
}

.item-check {
  margin-top: 3px;
}

.lock-icon {
  width: 22px;
  height: 22px;
  margin-top: 2px;
  color: var(--red);
}

.item-main {
  flex: 1;
  min-width: 0;
}

.item-title-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 14px;
  line-height: 1.35;
}

.item-name {
  flex: 1;
  min-width: 0;
  font-size: 16px;
  font-weight: 700;
}

.item-size {
  font-size: 13px;
  min-width: 70px;
  text-align: right;
  padding: 2px 8px;
  border-radius: 8px;
  background: rgba(69, 240, 168, 0.1);
  border: 1px solid rgba(69, 240, 168, 0.25);
  color: var(--green-soft);
  font-weight: 700;
  white-space: nowrap;
}

.item-location {
  padding: 4px 8px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: #ffffff;
  color: var(--green-soft);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}

.item-location:hover {
  border-color: var(--green-soft);
}

.item-summary {
  margin: 5px 0 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--muted);
}

.explanation-meta {
  display: flex;
  align-items: center;
  gap: 8px 12px;
  flex-wrap: wrap;
  margin-top: 8px;
  font-size: 11px;
}

.explanation-source {
  padding: 3px 7px;
  border: 1px solid rgba(98, 167, 255, 0.34);
  border-radius: 999px;
  background: rgba(98, 167, 255, 0.08);
  color: #9bc4ff;
}

.explanation-source.source-local-rule {
  border-color: rgba(69, 240, 168, 0.34);
  background: rgba(69, 240, 168, 0.08);
  color: var(--green-soft);
}

.explanation-source.source-unknown {
  border-color: rgba(255, 194, 75, 0.34);
  background: rgba(255, 194, 75, 0.08);
  color: var(--amber);
}

.explanation-evidence {
  color: var(--muted);
}

.cleanup-bar {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 14px 28px;
  background: rgba(255, 255, 255, 0.96);
  border-top: 1px solid var(--line);
  backdrop-filter: blur(10px);
}

.bar-count,
.bar-size {
  margin-right: 18px;
  font-weight: 700;
}

.bar-size {
  color: var(--green-soft);
}

.cleanup-progress {
  flex: 1;
  max-width: 560px;
  min-width: 260px;
}

.cleanup-progress-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 7px;
  font-size: 13px;
}

.cleanup-progress-head strong {
  color: var(--green-soft);
}

.cleanup-progress-file {
  display: block;
  overflow: hidden;
  margin-top: 5px;
  color: var(--muted);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cleanup-error {
  margin-top: 16px;
  color: var(--red);
}

.cleanup-submit {
  padding: 12px 22px;
  border: 0;
  border-radius: 10px;
  background: var(--green);
  color: #0b3b35;
  font: inherit;
  font-weight: 800;
  cursor: pointer;
}

.cleanup-submit:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.load-more {
  display: block;
  margin: 12px auto 2px;
  padding: 7px 14px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #ffffff;
  color: var(--green-soft);
  cursor: pointer;
}

.empty-filter {
  margin-top: 24px;
  color: var(--muted);
  text-align: center;
}

@media (max-width: 760px) {
  .quick-confirm {
    grid-template-columns: 1fr;
  }

  .quick-confirm-mascot {
    grid-row: auto;
  }

  .quick-detail-toggle {
    grid-column: 1;
  }

  .cleanup-tools {
    grid-template-columns: 1fr;
  }

  .batch-tools,
  .memory-summary {
    align-items: flex-start;
    flex-wrap: wrap;
  }
}
</style>
