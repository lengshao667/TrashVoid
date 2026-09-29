<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import AiSettings from '../components/AiSettings.vue'
import AiExplainButton from '../components/AiExplainButton.vue'
import ApplicationManager from '../components/ApplicationManager.vue'

const emit = defineEmits(['replay-guide', 'busy-change', 'daily-cleanup'])

const props = defineProps({
  drive: { type: String, default: 'C:' },
  initialFeature: { type: String, default: 'duplicates' }
})

const isElectronRuntime = /Electron/i.test(navigator.userAgent)
const active = ref(props.initialFeature)

const features = [
  { key: 'duplicates', name: '重复文件', icon: 'Files', desc: '找出内容一样的文件，只留一份。' },
  { key: 'apps', name: '应用管理', icon: 'FolderDelete', desc: '识别已安装应用，按用途和空间统一整理。' },
  { key: 'leftovers', name: '卸载残留', icon: 'CopyDocument', desc: '识别卸载后留下的可疑残留目录。' },
  { key: 'large', name: '全局大文件', icon: 'Search', desc: '全盘找最大的文件，按尺寸排个队。' },
  { key: 'recycle', name: '回收站', icon: 'Delete', desc: '按 7、30 或 60 天查看旧项目，确认后再永久删除。' },
  { key: 'memory', name: '内存占用', icon: 'Odometer', desc: '查看占用最高的进程，不做强制清空。' },
  { key: 'reports', name: '报告导出', icon: 'Document', desc: '把分析结果导出成 HTML 或 CSV。' },
  { key: 'schedule', name: '定期清理', icon: 'Clock', desc: '到点自动清理，用户可选开启。' },
  { key: 'ai', name: '智能解释', icon: 'MagicStick', desc: '查看解释依据和本地隐私边界。' }
]

const detailGroups = {
  duplicates: {
    title: '空间分析',
    description: '按大文件、重复文件和报告查看磁盘空间去向。',
    features: ['duplicates', 'large', 'reports']
  },
  large: { group: 'duplicates' },
  reports: { group: 'duplicates' },
  apps: {
    title: '应用',
    description: '查看电脑上的应用、实际用途和空间占用，并启动应用卸载。',
    features: ['apps']
  },
  leftovers: { group: 'apps' },
  recycle: {
    title: '回收站',
    description: '查看可恢复内容，或按保留天数清理旧项目。',
    features: ['recycle']
  },
  memory: {
    title: '运行内存',
    description: '定位高占用软件，不进行没有意义的强制内存清空。',
    features: ['memory']
  },
  schedule: {
    title: '设置',
    description: '管理定时清理与 AI 解释边界。',
    features: ['schedule', 'ai']
  },
  ai: { group: 'schedule' }
}

const activeGroupKey = computed(() => detailGroups[active.value]?.group || active.value)
const activeGroup = computed(() => detailGroups[activeGroupKey.value] || detailGroups.duplicates)
const visibleFeatures = computed(() => features.filter((feature) => activeGroup.value.features.includes(feature.key)))
const pageTitle = computed(() => ({ duplicates: '重复文件', large: '大文件', reports: '报告导出' }[active.value] || activeGroup.value.title))
const pageDescription = computed(() => ({
  duplicates: '找出内容完全相同的文件，选择保留的一份后再处理其余副本。',
  large: '按大小查看全盘大文件，先看位置和用途，再决定是否处理。',
  reports: '导出本次大文件和重复文件分析，方便离线查看或请他人协助判断。'
}[active.value] || activeGroup.value.description))
const showFeatureGrid = computed(() => visibleFeatures.value.length > 1 && activeGroupKey.value !== 'duplicates')

const mockDuplicates = [
  { id: 'dup1', name: '照片备份副本.jpg', sizeGb: 1.2, count: 3 },
  { id: 'dup2', name: '项目压缩包.zip', sizeGb: 0.8, count: 2 },
  { id: 'dup3', name: '演示视频.mp4', sizeGb: 0.9, count: 2 }
]

const mockApps = [
  { id: 'mock-wechat', name: '微信', bytes: 3.1 * 1024 ** 3, purposeCategory: 'communication', purposeLabel: '聊天与会议', purposeSummary: '微信用于聊天、语音视频、文件传输和小程序。', publisher: 'Tencent', version: '4.0', installed: '20260901', location: 'C:\\Program Files\\Tencent\\Weixin\\Weixin.exe', uninstallAvailable: true },
  { id: 'mock-steam', name: 'Steam', bytes: 10.3 * 1024 ** 3, purposeCategory: 'game-platform', purposeLabel: '游戏平台', purposeSummary: 'Steam 用于购买、下载、更新和启动电脑游戏。', publisher: 'Valve Corporation', version: '2.10', installed: '20260212', location: 'D:\\Steam\\Steam.exe', uninstallAvailable: true },
  { id: 'mock-tool', name: '便携工具', bytes: 24 * 1024 ** 2, purposeCategory: 'utility', purposeLabel: '实用工具', purposeSummary: '这是用于完成特定电脑操作的便携应用。', location: 'D:\\Download\\便携工具.exe', uninstallAvailable: false }
]

const mockLeftovers = [
  { name: '旧版输入法残留', sizeMb: 320 },
  { name: '已卸载软件注册表项', sizeMb: 58 }
]

const mockLargeFiles = [
  { name: '电影收藏.mp4', path: 'D:\\媒体', sizeGb: 12.4 },
  { name: '磁盘镜像.iso', path: 'D:\\下载', sizeGb: 8.6 },
  { name: '开发日志.log', path: 'C:\\工作', sizeGb: 4.2 }
]

const duplicates = ref([])
const duplicateToken = ref(null)
const duplicateAnalysis = ref({ scannedFiles: 0, partial: false })
const largeFiles = ref([])
const largeToken = ref(null)
const largeAnalysis = ref({ scannedFiles: 0, partial: false })
const apps = ref([])
const appsEnriching = ref(false)
const appWarnings = ref([])
const leftoversLoading = ref(false)
const leftovers = ref([])
const recycleInfo = ref({ count: 0, bytes: 0, sizeGb: 0, eligibleCount: 0, eligibleBytes: 0, eligibleSizeGb: 0, token: null })
const recycleRetentionDays = ref(30)
const recycleProgress = ref({ completed: 0, total: 0 })
const memoryInfo = ref({ totalGb: 0, usedGb: 0, freeGb: 0, processes: [] })
const ruleUpdateStatus = ref({ source: 'bundled', version: '', ruleCount: 0, canRollback: false, error: null })
const ruleUpdatePreview = ref(null)
const ruleUpdateToken = ref(null)
const ruleUpdateLoading = ref(false)
const leftoverToken = ref(null)
const loading = ref(false)
const analysisError = ref('')
const reportLoading = ref(false)
const reportMessage = ref('')
const deletingDuplicate = ref('')
const deletingLarge = ref('')
const emptyingRecycleBin = ref(false)
const expandedDuplicateIds = ref([])
const duplicateKeepPaths = ref({})
let analysisRequestId = 0
let pendingScanFeature = null
let stopRecycleProgress = null
watch(() => Boolean(deletingDuplicate.value || deletingLarge.value || emptyingRecycleBin.value), value => emit('busy-change', value), { immediate: true })
function cancelPendingAnalysis() {
  if (pendingScanFeature) Promise.resolve(window.trashVoidAPI?.cancelAdvancedScan?.(pendingScanFeature)).catch(() => {})
  pendingScanFeature = null
}

const scheduleEnabled = ref(false)
const scheduleFrequency = ref('每周')
const scheduleMessage = ref('')
const scheduleRegistered = ref(null)
const scheduleSaving = ref(false)
const scheduleHistoryError = ref('')
const scheduleHistory = ref({ runs: [], totalCount: 0, totalBytes: 0 })

function remind() {
  if (isElectronRuntime) ElMessage.error('桌面功能接口没有加载成功，请关闭 TrashVoid 后重新打开。')
  else ElMessage.info('浏览器中只展示开发预览，请在 TrashVoid 桌面版使用此功能。')
}

function showItemLocation(targetPath) {
  if (targetPath && window.trashVoidAPI?.showItemInFolder) {
    window.trashVoidAPI.showItemInFolder(targetPath)
  } else {
    remind()
  }
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${value} B`
}

function formatMb(value) {
  const size = Number(value) || 0
  return size >= 1024 ? `${(size / 1024).toFixed(2)} GB` : `${size.toFixed(1)} MB`
}

function toggleDuplicate(group) {
  expandedDuplicateIds.value = expandedDuplicateIds.value.includes(group.id)
    ? expandedDuplicateIds.value.filter((id) => id !== group.id)
    : [...expandedDuplicateIds.value, group.id]
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[character]))
}

function escapeCsv(value) {
  const text = String(value ?? '')
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

async function loadAnalysis(refreshApps = false) {
  if (pendingScanFeature && pendingScanFeature !== active.value) cancelPendingAnalysis()
  const requestId = ++analysisRequestId
  pendingScanFeature = ['duplicates', 'large'].includes(active.value) ? active.value : null
  appsEnriching.value = false
  leftoversLoading.value = false
  analysisError.value = ''
  if (!['duplicates', 'large', 'apps', 'leftovers', 'recycle', 'memory', 'rules'].includes(active.value)) {
    loading.value = false
    return
  }
  if (active.value === 'duplicates') {
    duplicates.value = []
    duplicateToken.value = null
    duplicateAnalysis.value = { scannedFiles: 0, partial: false }
  } else if (active.value === 'large') {
    largeFiles.value = []
    largeToken.value = null
    largeAnalysis.value = { scannedFiles: 0, partial: false }
  } else if (active.value === 'apps') {
    apps.value = []
    appWarnings.value = []
    leftovers.value = []
    leftoverToken.value = null
  }
  else if (active.value === 'leftovers') {
    leftovers.value = []
    leftoverToken.value = null
  }
  loading.value = true
  try {
    if (active.value === 'duplicates' && window.trashVoidAPI?.findDuplicates) {
      const result = await window.trashVoidAPI.findDuplicates(props.drive)
      if (requestId !== analysisRequestId) return
      duplicates.value = result.groups || result
      duplicateToken.value = result.token || null
      duplicateAnalysis.value = {
        scannedFiles: result.scannedFiles || 0,
        partial: result.partial === true,
        sourceNote: result.sourceNote || '', resultLimited: result.resultLimited === true
      }
      duplicateKeepPaths.value = Object.fromEntries(duplicates.value.map((group) => [
        group.id,
        group.copies?.[0]?.path || group.files?.[0] || ''
      ]))
    } else if (active.value === 'large' && window.trashVoidAPI?.findLargeFiles) {
      const result = await window.trashVoidAPI.findLargeFiles(props.drive, { refresh: refreshApps === true })
      if (requestId !== analysisRequestId) return
      largeFiles.value = result.items || result
      largeToken.value = result.token || null
      largeAnalysis.value = {
        scannedFiles: result.scannedFiles || largeFiles.value.length,
        partial: result.partial === true,
        sourceNote: result.sourceNote || '', scannedAt: result.scannedAt || '', resultLimited: result.resultLimited === true,
        warning: result.warning || ''
      }
    } else if (active.value === 'apps' && (window.trashVoidAPI?.getApplicationInventory || window.trashVoidAPI?.listInstalledApps)) {
      const api = window.trashVoidAPI
      const result = api.getApplicationInventory
        ? await api.getApplicationInventory(refreshApps).catch(() => ({ items: [], phase: 'basic', warnings: ['正在尝试读取其他应用来源…'] }))
        : await api.listInstalledApps()
      if (requestId !== analysisRequestId) return
      apps.value = result.items || result
      appWarnings.value = result.warnings || []
      if (api.getApplicationDetails && result.phase !== 'complete') {
        appsEnriching.value = true
        api.getApplicationDetails().then(snapshot => {
          if (requestId !== analysisRequestId) return
          apps.value = snapshot.items
          appWarnings.value = snapshot.warnings || []
        }).catch(error => {
          if (requestId === analysisRequestId) appWarnings.value = [error.message || '补充信息未完成，可刷新应用重试。']
        }).finally(() => {
          if (requestId === analysisRequestId) appsEnriching.value = false
        })
      }
    } else if (active.value === 'leftovers' && window.trashVoidAPI?.findLeftovers) {
      const result = await window.trashVoidAPI.findLeftovers()
      if (requestId !== analysisRequestId) return
      leftovers.value = result.items || result
      leftoverToken.value = result.token || null
    } else if (active.value === 'recycle' && window.trashVoidAPI?.getRecycleBinInfo) {
      const result = await window.trashVoidAPI.getRecycleBinInfo(recycleRetentionDays.value)
      if (requestId !== analysisRequestId) return
      recycleInfo.value = result
    } else if (active.value === 'memory' && window.trashVoidAPI?.listMemoryProcesses) {
      const result = await window.trashVoidAPI.listMemoryProcesses()
      if (requestId !== analysisRequestId) return
      memoryInfo.value = result
    } else if (active.value === 'rules' && window.trashVoidAPI?.getRuleUpdateStatus) {
      const result = await window.trashVoidAPI.getRuleUpdateStatus()
      if (requestId !== analysisRequestId) return
      ruleUpdateStatus.value = result
    } else if (!isElectronRuntime) {
      duplicates.value = mockDuplicates
      largeFiles.value = mockLargeFiles
      apps.value = mockApps
      leftovers.value = mockLeftovers
    } else {
      throw new Error('Desktop analysis API unavailable')
    }
  } catch {
    if (requestId === analysisRequestId) {
      const featureName = features.find((feature) => feature.key === active.value)?.name || '当前功能'
      analysisError.value = `${featureName}未能完成，没有使用演示数据。请重试或重新打开 TrashVoid。`
      ElMessage.error(analysisError.value)
    }
  } finally {
    if (requestId === analysisRequestId) { loading.value = false; pendingScanFeature = null }
  }
}

async function checkAppLeftovers() {
  if (leftoversLoading.value || !window.trashVoidAPI?.findLeftovers) return
  const requestId = analysisRequestId
  leftoversLoading.value = true
  try {
    const result = await window.trashVoidAPI.findLeftovers()
    if (requestId !== analysisRequestId) return
    leftovers.value = result.items || result
    leftoverToken.value = result.token || null
    if (!leftovers.value.length) ElMessage.info('没有发现高置信度卸载残留。')
  } catch { ElMessage.error('卸载残留检查未完成，请重试。') }
  finally { if (requestId === analysisRequestId) leftoversLoading.value = false }
}

async function emptyRecycleBin() {
  if (!recycleInfo.value.token || recycleInfo.value.eligibleCount === 0) return
  try {
    await ElMessageBox.confirm(
      `将永久删除回收站中已超过 ${recycleRetentionDays.value} 天的 ${recycleInfo.value.eligibleCount} 项（${formatBytes(recycleInfo.value.eligibleBytes)}）。比这更新的项目会保留，是否继续？`,
      '永久删除旧回收站项目',
      {
        type: 'warning',
        confirmButtonText: '确认永久删除',
        cancelButtonText: '返回检查'
      }
    )
  } catch {
    return
  }

  emptyingRecycleBin.value = true
  recycleProgress.value = { completed: 0, total: recycleInfo.value.eligibleCount }
  try {
    const result = await window.trashVoidAPI.emptyRecycleBin(recycleInfo.value.token)
    if (result.status === 'expired') {
      ElMessage.warning('这份回收站预览已经过期，请检查刷新后的结果。')
    } else if (result.count > 0 && result.failed > 0) {
      ElMessage.warning(`已永久删除 ${result.count} 项，另有 ${result.failed} 项因路径变化、占用或安全检查未通过而保留。`)
    } else if (result.count > 0) {
      ElMessage.success(`已永久删除 ${result.count} 项，共释放 ${formatBytes(result.bytes)}。`)
    } else {
      ElMessage.warning('没有项目被删除，回收站内容可能已经变化。')
    }
    recycleInfo.value = await window.trashVoidAPI.getRecycleBinInfo(recycleRetentionDays.value)
  } catch {
    ElMessage.error('回收站旧项目删除失败，可能有文件正在使用或权限不足。')
  } finally {
    emptyingRecycleBin.value = false
    recycleProgress.value = { completed: 0, total: 0 }
  }
}

async function openRecycleBin() {
  if (!window.trashVoidAPI?.openRecycleBin) return remind()
  try {
    const opened = await window.trashVoidAPI.openRecycleBin()
    if (!opened) ElMessage.error('无法打开系统回收站，请稍后重试。')
  } catch {
    ElMessage.error('无法打开系统回收站，请稍后重试。')
  }
}

function openTaskManager() {
  if (window.trashVoidAPI?.openTaskManager) window.trashVoidAPI.openTaskManager()
}

async function removeLeftover(item) {
  if (!leftoverToken.value || !window.trashVoidAPI?.trashLeftover) return remind()
  try {
    await ElMessageBox.confirm(`确认将“${item.name}”移入回收站吗？请先确认软件已经卸载。`, '确认清理残留', { type: 'warning' })
  } catch {
    return
  }
  try {
    const result = await window.trashVoidAPI.trashLeftover(leftoverToken.value, item.id)
    if (result.count > 0) {
      leftovers.value = leftovers.value.filter((candidate) => candidate.id !== item.id)
      ElMessage.success('残留目录已移入回收站。')
    } else {
      ElMessage.warning('残留目录没有被移动。')
    }
  } catch {
    ElMessage.error('残留清理失败。')
  }
}

async function removeDuplicateGroup(group) {
  const requestId = analysisRequestId, token = duplicateToken.value
  if (!duplicateToken.value || !window.trashVoidAPI?.trashDuplicates) return remind()
  const keepPath = duplicateKeepPaths.value[group.id]
  if (!keepPath || !group.files?.includes(keepPath)) {
    ElMessage.warning('请先展开副本列表，选择要保留的一份。')
    return
  }
  try {
    await ElMessageBox.confirm(
      `将保留“${keepPath}”，其余 ${group.count - 1} 个副本移入回收站，是否继续？`,
      '确认清理重复文件',
      { type: 'warning' }
    )
  } catch {
    return
  }
  if (requestId !== analysisRequestId || duplicateToken.value !== token) return ElMessage.warning('结果已变化，请重新选择副本。')

  deletingDuplicate.value = group.id
  try {
    const result = await window.trashVoidAPI.trashDuplicates(token, group.id, keepPath)
    if (requestId !== analysisRequestId) return
    if (result.count > 0) {
      if (result.failed > 0 && Array.isArray(result.remainingFiles)) {
        const remaining = new Set(result.remainingFiles)
        duplicates.value = duplicates.value.map((item) => item.id === group.id
          ? {
              ...item,
              files: item.files.filter((filePath) => remaining.has(filePath)),
              copies: item.copies.filter((copy) => remaining.has(copy.path)),
              count: result.remainingFiles.length,
              reclaimableBytes: item.bytes * Math.max(0, result.remainingFiles.length - 1)
            }
          : item)
        ElMessage.warning(`已移入回收站 ${result.count} 个文件，另有 ${result.failed} 个未能处理。`)
      } else {
        duplicates.value = duplicates.value.filter((item) => item.id !== group.id)
        ElMessage.success(`已移入回收站 ${result.count} 个文件。`)
      }
    } else {
      ElMessage.warning(result.status === 'expired' ? '结果已过期，请重新查找重复文件。' : '没有文件被移入回收站，请重新检查副本。')
    }
  } catch (error) {
    ElMessage.error(error.message || '重复文件清理失败，请重新查找。')
  } finally {
    deletingDuplicate.value = ''
  }
}

async function removeLargeFile(item) {
  const requestId = analysisRequestId, token = largeToken.value
  if (!item.canDelete || !largeToken.value || deletingLarge.value || !window.trashVoidAPI?.trashLargeFile) return
  try {
    await ElMessageBox.confirm(
      `${item.name}\n${item.path}\n确认不再需要后，将此文件移入回收站？`,
      '确认处理大文件',
      { type: 'warning', confirmButtonText: '移入回收站', cancelButtonText: '保留' }
    )
  } catch { return }
  if (requestId !== analysisRequestId || largeToken.value !== token) return
  deletingLarge.value = item.id
  try {
    await window.trashVoidAPI.trashLargeFile(token, item.id)
    if (requestId !== analysisRequestId) return
    largeFiles.value = largeFiles.value.filter(candidate => candidate.id !== item.id)
    ElMessage.success('已移入回收站，需要时可从回收站恢复。')
  } catch (error) {
    if (requestId !== analysisRequestId) return
    largeToken.value = null
    ElMessage.error(String(error.message || '大文件处理失败，请重新扫描。').replace('重新搜索', '重新扫描'))
  }
  finally { deletingLarge.value = '' }
}

async function selectRuleUpdate() {
  if (!window.trashVoidAPI?.selectRuleUpdate) return remind()
  ruleUpdateLoading.value = true
  try {
    const result = await window.trashVoidAPI.selectRuleUpdate()
    if (result.status !== 'ready') return
    ruleUpdatePreview.value = result.preview
    ruleUpdateToken.value = result.token
  } catch (error) {
    ElMessage.error(error?.message || '规则包校验失败。')
  } finally {
    ruleUpdateLoading.value = false
  }
}

async function applyRuleUpdate() {
  if (!ruleUpdateToken.value || !ruleUpdatePreview.value) return
  const changes = ruleUpdatePreview.value.changes
  const riskUpgrades = changes.changed.filter((item) => item.beforeRisk === 'caution' && item.afterRisk === 'safe').length
  try {
    await ElMessageBox.confirm(
      `版本 ${ruleUpdatePreview.value.version}：新增 ${changes.added.length} 条、修改 ${changes.changed.length} 条、移除 ${changes.removed.length} 条。${riskUpgrades ? `其中 ${riskUpgrades} 条从“需确认”改为“低风险”。` : ''}应用后必须重新扫描，是否继续？`,
      '应用已验签规则包',
      { type: riskUpgrades ? 'warning' : 'info', confirmButtonText: '应用并重新扫描', cancelButtonText: '继续检查' }
    )
  } catch {
    return
  }
  ruleUpdateLoading.value = true
  try {
    const result = await window.trashVoidAPI.applyRuleUpdate(ruleUpdateToken.value)
    if (result.status === 'busy') ElMessage.warning('扫描正在进行，请结束扫描后重新选择规则包。')
    else if (result.status === 'expired') ElMessage.warning('规则包预览已过期，请重新选择。')
    else if (result.status === 'applied') {
      ruleUpdateStatus.value = result
      ElMessage.success('规则已更新，旧扫描结果已经失效，请重新扫描。')
    }
    ruleUpdatePreview.value = null
    ruleUpdateToken.value = null
  } catch (error) {
    ElMessage.error(error?.message || '规则更新失败，仍会使用原有规则。')
  } finally {
    ruleUpdateLoading.value = false
  }
}

async function rollbackRuleUpdate() {
  if (!ruleUpdateStatus.value.canRollback || !window.trashVoidAPI?.rollbackRuleUpdate) return
  try {
    await ElMessageBox.confirm(
      '回滚后旧扫描结果会失效，需要重新扫描。是否继续？',
      '回滚清理规则',
      { type: 'warning', confirmButtonText: '确认回滚', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  ruleUpdateLoading.value = true
  try {
    const result = await window.trashVoidAPI.rollbackRuleUpdate()
    if (result.status === 'busy') ElMessage.warning('扫描正在进行，请结束扫描后再回滚。')
    else if (result.status === 'rolled-back') {
      ruleUpdateStatus.value = result
      ruleUpdatePreview.value = null
      ruleUpdateToken.value = null
      ElMessage.success('规则已回滚，旧扫描结果已经失效。')
    } else ElMessage.warning('没有可回滚的规则版本。')
  } catch (error) {
    ElMessage.error(error?.message || '规则回滚失败。')
  } finally {
    ruleUpdateLoading.value = false
  }
}

watch(() => props.initialFeature, (feature) => {
  if (feature && feature !== active.value) active.value = feature
})
async function loadScheduleHistory() {
  try {
    scheduleHistory.value = await window.trashVoidAPI?.getScheduleHistory?.() || { runs: [], totalCount: 0, totalBytes: 0 }
    scheduleHistoryError.value = ''
  } catch (error) {
    scheduleHistoryError.value = error?.message || '清理记录暂时无法读取，请重试。'
  }
}
function applyScheduleStatus(schedule) {
  scheduleEnabled.value = schedule.enabled === true
  scheduleFrequency.value = schedule.frequency || '每周'
  scheduleRegistered.value = schedule.registered ?? null
  if (schedule.statusError) return schedule.statusError
  if (!schedule.enabled && schedule.registered) return '自动清理已停止，但 Windows 中仍有残留任务，请再次关闭以移除。'
  if (schedule.enabled && (!schedule.registered || schedule.taskEnabled === false)) return '系统计划任务不存在或已被停用，请重新关闭后开启。'
  return schedule.enabled ? '定期清理计划已写入 Windows 任务计划程序。' : '已关闭定期清理计划。'
}
watch([active, () => props.drive], () => {
  loadAnalysis()
  if (active.value === 'schedule') loadScheduleHistory()
}, { immediate: true })
watch(recycleRetentionDays, () => {
  if (active.value === 'recycle') loadAnalysis()
})

function applicationChanged() {
  if (active.value === 'apps') loadAnalysis(true)
}
onMounted(async () => {
  window.addEventListener('trashvoid-applications-changed', applicationChanged)
  stopRecycleProgress = window.trashVoidAPI?.onRecycleProgress?.((progress) => {
    if (!emptyingRecycleBin.value) return
    recycleProgress.value = {
      completed: Number(progress?.completed) || 0,
      total: Number(progress?.total) || recycleInfo.value.eligibleCount
    }
  })
  if (!window.trashVoidAPI?.getSchedule) {
    if (isElectronRuntime) scheduleMessage.value = '桌面接口没有加载成功，无法读取定期清理设置。'
    return
  }
  try {
    const schedule = await window.trashVoidAPI.getSchedule()
    scheduleMessage.value = applyScheduleStatus(schedule)
    await loadScheduleHistory()
  } catch {
    scheduleMessage.value = '无法读取定期清理设置。'
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('trashvoid-applications-changed', applicationChanged)
  analysisRequestId += 1
  cancelPendingAnalysis()
  emit('busy-change', false)
  stopRecycleProgress?.()
})

async function saveSchedule() {
  if (scheduleSaving.value) return
  if (!window.trashVoidAPI?.setSchedule) {
    scheduleEnabled.value = false
    scheduleMessage.value = isElectronRuntime
      ? '桌面接口没有加载成功，定期清理未保存。'
      : '浏览器预览不会创建定期清理任务。'
    return
  }
  scheduleSaving.value = true
  try {
    const schedule = await window.trashVoidAPI.setSchedule({
      enabled: scheduleEnabled.value,
      frequency: scheduleFrequency.value,
      drive: props.drive
    })
    scheduleMessage.value = applyScheduleStatus(schedule)
  } catch (error) {
    try { applyScheduleStatus(await window.trashVoidAPI.getSchedule()) }
    catch { scheduleRegistered.value = null }
    scheduleMessage.value = error?.message || '计划保存失败，请重试。'
  } finally { scheduleSaving.value = false }
}

async function exportReport(format) {
  reportLoading.value = true
  reportMessage.value = '正在重新扫描大文件和重复文件，请稍候…'
  try {
    let report = {
      drive: props.drive,
      generatedAt: new Date().toISOString(),
      largeFiles: largeFiles.value,
      duplicates: duplicates.value
    }
    if (window.trashVoidAPI?.getReportData) report = await window.trashVoidAPI.getReportData(props.drive)
    else if (isElectronRuntime) throw new Error('Desktop report API unavailable')

    reportMessage.value = '扫描完成，正在生成报告文件…'
    const content = format === 'CSV'
      ? [
          '类型,名称,路径,大小GB,数量,解释',
          ...report.largeFiles.map((item) => [
            '大文件', item.name, item.path, item.sizeGb, 1, item.plainSummary || ''
          ].map(escapeCsv).join(',')),
          ...report.duplicates.map((item) => [
            '重复文件', item.name, (item.files || []).join(' | '), item.sizeGb, item.count, item.plainSummary || ''
          ].map(escapeCsv).join(','))
        ].join('\n')
      : `<html><meta charset="utf-8"><title>TrashVoid 报告</title><body><h1>TrashVoid 报告</h1><p>盘符：${escapeHtml(report.drive)}</p><p>生成时间：${escapeHtml(report.generatedAt)}</p><h2>大文件</h2><pre>${escapeHtml(JSON.stringify(report.largeFiles, null, 2))}</pre><h2>重复文件</h2><pre>${escapeHtml(JSON.stringify(report.duplicates, null, 2))}</pre></body></html>`
    const blob = new Blob([content], { type: format === 'CSV' ? 'text/csv;charset=utf-8' : 'text/html;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `trashvoid-report-${report.drive}.${format.toLowerCase()}`
    a.click()
    URL.revokeObjectURL(url)
    reportMessage.value = '报告已生成并下载。'
  } catch {
    reportMessage.value = '报告生成失败，请稍后重试。'
  } finally {
    reportLoading.value = false
  }
}
</script>

<template>
  <main class="page advanced-page" :class="{ 'readable-workspace': ['apps', 'duplicates', 'large'].includes(active) }">
    <section class="advanced-body">
      <h1 v-if="activeGroupKey !== 'apps'">{{ pageTitle }}</h1>
      <p v-if="activeGroupKey !== 'apps'" class="muted">{{ pageDescription }}</p>
      <el-button v-if="activeGroupKey === 'schedule'" @click="$emit('replay-guide')">重新观看新手指引</el-button>

      <div v-if="showFeatureGrid" class="feature-grid">
        <button
          v-for="f in visibleFeatures"
          :key="f.key"
          class="feature-card"
          :class="{ active: active === f.key }"
          @click="active = f.key"
        >
          <el-icon :size="26"><component :is="f.icon" /></el-icon>
          <strong>{{ f.name }}</strong>
          <span>{{ f.desc }}</span>
        </button>
      </div>

      <div class="advanced-panel panel">
        <el-alert
          v-if="analysisError"
          type="error"
          :closable="false"
          title="分析没有完成"
          :description="analysisError"
          show-icon
        />

        <template v-else-if="active === 'duplicates'">
          <div class="large-title-row"><div class="panel-title">重复文件</div><el-button size="small" :disabled="!!deletingDuplicate" :loading="loading" @click="loadAnalysis()">重新查找</el-button></div>
          <p v-if="!loading && duplicateAnalysis.sourceNote" class="panel-note">{{ duplicateAnalysis.sourceNote }}</p>
          <el-skeleton v-if="loading" :rows="3" animated />
          <div v-else-if="duplicates.length === 0" class="muted">当前检查范围内没有找到重复文件。{{ duplicateAnalysis.partial ? '本次为部分结果，不能据此认定其他位置没有副本。' : '' }}</div>
          <template v-else>
            <p class="panel-note">
              已检查 {{ duplicateAnalysis.scannedFiles }} 个文件；
              {{ duplicateAnalysis.partial ? '部分位置未读到、已停止或达到扫描上限，当前不是完整结果。' : '当前检查范围已完成。' }}
              {{ duplicateAnalysis.resultLimited ? '只显示可释放容量最多的 50 组。' : '' }}
            </p>
            <div class="duplicate-list data-table readable-table">
              <div class="data-head"><span>文件名与作用</span><span>副本 / 每份大小</span><span>可释放</span><span>操作</span></div>
              <div v-for="d in duplicates" :key="d.id" class="duplicate-group">
                <div class="duplicate-summary data-row">
                  <div class="duplicate-name data-cell"><div class="advanced-item-main"><strong class="data-title">{{ d.name }}</strong><span class="data-subtitle" :title="d.plainSummary">{{ d.plainSummary }}</span></div></div>
                  <div class="data-cell"><span>{{ d.count }} 份副本</span><span class="data-subtitle">每份 {{ formatBytes(d.bytes) }}</span></div>
                  <strong class="data-size">{{ formatBytes(d.reclaimableBytes) }}</strong>
                  <div class="data-actions"><el-button size="small" @click="toggleDuplicate(d)">{{ expandedDuplicateIds.includes(d.id) ? '收起副本' : '查看副本' }}</el-button><AiExplainButton :path="d.files?.[0] || d.path" label="识别" /><el-button size="small" :disabled="!!deletingDuplicate || !duplicateToken || !duplicateKeepPaths[d.id] || d.copies?.some(copy => copy.path !== duplicateKeepPaths[d.id] && copy.canDelete !== true)" :loading="deletingDuplicate === d.id" @click="removeDuplicateGroup(d)">清理其余副本</el-button></div>
                </div>
                <el-radio-group v-if="expandedDuplicateIds.includes(d.id)" v-model="duplicateKeepPaths[d.id]" class="duplicate-copies data-table readable-table">
                  <div class="data-head"><span>副本位置与作用</span><span>大小</span><span>保留</span><span>操作</span></div>
                  <div v-for="copy in d.copies" :key="copy.id" class="duplicate-copy data-row">
                    <div class="data-cell"><span class="data-title data-ellipsis" :title="copy.path">{{ copy.path }}</span><span class="data-subtitle" :title="copy.plainSummary">{{ copy.plainSummary }}</span></div>
                    <strong class="data-size">{{ formatBytes(copy.bytes) }}</strong>
                    <el-radio :value="copy.path">保留这份</el-radio>
                    <div class="data-actions"><el-button size="small" @click="showItemLocation(copy.path)">位置</el-button></div>
                  </div>
                </el-radio-group>
              </div>
            </div>
          </template>
        </template>

        <template v-else-if="active === 'apps'">
          <ApplicationManager
            :apps="apps"
            :leftovers="leftovers"
            :loading="loading"
            :enriching="appsEnriching"
            :warnings="appWarnings"
            :leftovers-loading="leftoversLoading"
            @location="showItemLocation"
            @remove-leftover="removeLeftover"
            @refresh="loadAnalysis(true)"
            @check-leftovers="checkAppLeftovers"
          />

        </template>

        <template v-else-if="active === 'leftovers'">
          <div class="panel-title">残留清理</div>
          <p class="panel-note">这里只显示“卸载登记异常且目录名完全一致”的项目；仍需确认软件已经卸载。</p>
          <el-skeleton v-if="loading" :rows="3" animated />
          <div v-else-if="leftovers.length === 0" class="muted">没有发现高置信度残留。</div>
          <div v-else class="leftover-list data-table">
            <div class="data-head"><span>残留名称与作用</span><span>大小</span><span>位置</span><span>操作</span></div>
            <div v-for="l in leftovers" :key="l.id || l.name" class="data-row">
              <div class="data-cell"><strong class="data-title">{{ l.name }}</strong><span class="data-subtitle" :title="l.plainSummary">{{ l.plainSummary }}</span></div>
              <strong class="data-size">{{ formatMb(l.sizeMb) }}</strong>
              <span class="data-ellipsis" :title="l.path">{{ l.path }}</span>
              <div class="data-actions"><el-button size="small" @click="showItemLocation(l.path)">位置</el-button><el-button size="small" @click="removeLeftover(l)">移入回收站</el-button></div>
            </div>
          </div>
        </template>

        <template v-else-if="active === 'large'">
          <div class="large-title-row"><div class="panel-title">全局大文件</div><el-button size="small" :disabled="!!deletingLarge" :loading="loading" @click="loadAnalysis(true)">重新扫描</el-button></div>
          <p v-if="!loading && largeAnalysis.sourceNote" class="panel-note">{{ largeAnalysis.sourceNote }}<span v-if="largeAnalysis.scannedAt"> 统计于 {{ new Date(largeAnalysis.scannedAt).toLocaleString('zh-CN', { hour12: false }) }}。</span></p>
          <el-skeleton v-if="loading" :rows="3" animated />
          <div v-else-if="largeFiles.length === 0" class="muted">没有找到可显示的大文件。</div>
          <template v-else>
            <p class="panel-note">
              已从 {{ drive }} 根目录检查 {{ largeAnalysis.scannedFiles }} 个文件；
              {{ largeAnalysis.partial ? '部分位置未读到、已停止或达到扫描上限，当前不是完整结果。' : '当前检查范围已完成。' }}
              {{ largeAnalysis.resultLimited ? '只展示容量最大的 50 项，不是全部文件。' : '' }}
            </p>
            <p v-if="largeAnalysis.warning" class="panel-note">{{ largeAnalysis.warning }}</p>
            <div class="large-file-list data-table readable-table">
              <div class="data-head"><span>文件名、用途与位置</span><span>类型</span><span>占用空间</span><span>操作</span></div>
              <div v-for="f in largeFiles" :key="f.id" class="large-file-entry data-row">
                <div class="duplicate-name data-cell"><div class="advanced-item-main"><strong class="data-title">{{ f.name }}</strong><span class="data-subtitle" :title="f.plainSummary">{{ f.plainSummary }}</span><span v-if="!f.canDelete && f.reason" class="data-subtitle">处理建议：{{ f.reason }}</span><span class="data-path" :title="f.path">{{ f.path }}</span></div></div>
                <span>{{ f.contentLabel || '文件' }}</span>
                <strong class="data-size">{{ formatBytes(f.bytes) }}</strong>
                <div class="data-actions"><el-button size="small" @click="showItemLocation(f.path)">位置</el-button><AiExplainButton :path="f.path" label="识别" /><el-button v-if="f.canDelete" size="small" type="danger" plain :disabled="!largeToken || !!deletingLarge" :loading="deletingLarge === f.id" @click="removeLargeFile(f)">移入回收站</el-button><el-button v-else-if="f.managementAction === 'daily-cleanup'" size="small" @click="emit('daily-cleanup')">日常清理</el-button><span v-else class="data-action-note" :title="f.reason">{{ f.actionLabel || '先确认用途' }}</span></div>
              </div>
            </div>
          </template>
        </template>

        <template v-else-if="active === 'recycle'">
          <div class="panel-title">回收站管理</div>
          <el-skeleton v-if="loading" :rows="2" animated />
          <template v-else>
            <p class="panel-note">默认参考 Windows 存储感知的 30 天保留方式。TrashVoid 不会自动清空，也不会删除比所选天数更新的项目。</p>
            <div class="recycle-retention">
              <span>只处理已在回收站超过</span>
              <el-select v-model="recycleRetentionDays" size="small" :disabled="emptyingRecycleBin">
                <el-option label="7 天" :value="7" />
                <el-option label="30 天（推荐）" :value="30" />
                <el-option label="60 天" :value="60" />
              </el-select>
            </div>
            <div class="row-item">
              <span>当前可恢复内容</span>
              <span class="muted">{{ recycleInfo.count }} 项</span>
              <span class="tone-caution">{{ formatBytes(recycleInfo.bytes) }}</span>
              <el-button size="small" @click="openRecycleBin">打开回收站</el-button>
            </div>
            <div class="row-item">
              <span>超过 {{ recycleRetentionDays }} 天</span>
              <span class="muted">{{ recycleInfo.eligibleCount }} 项</span>
              <span class="tone-caution">{{ formatBytes(recycleInfo.eligibleBytes) }}</span>
              <el-button
                size="small"
                type="danger"
                :disabled="recycleInfo.eligibleCount === 0 || !recycleInfo.token"
                :loading="emptyingRecycleBin"
                @click="emptyRecycleBin"
              >
                永久删除旧项目
              </el-button>
            </div>
            <div v-if="emptyingRecycleBin" class="recycle-progress" aria-live="polite">
              <el-progress
                :percentage="recycleProgress.total ? Math.round(recycleProgress.completed / recycleProgress.total * 100) : 0"
                :stroke-width="8"
              />
              <span>正在核对并删除：{{ recycleProgress.completed }} / {{ recycleProgress.total }} 项</span>
            </div>
            <p v-if="recycleInfo.scanPartial" class="panel-note tone-caution">部分目录未能完整统计，本次只会处理已经成功核对的项目。</p>
            <p v-if="recycleInfo.orphanMetadataCount" class="panel-note">已忽略 {{ recycleInfo.orphanMetadataCount }} 条没有对应文件的失效索引，不会把它们当成可恢复内容或删除目标。</p>
          </template>
        </template>

        <template v-else-if="active === 'memory'">
          <div class="panel-title">内存占用</div>
          <el-skeleton v-if="loading" :rows="4" animated />
          <template v-else>
            <p class="panel-note">
              已用 {{ memoryInfo.usedGb }} GB / 共 {{ memoryInfo.totalGb }} GB，可用 {{ memoryInfo.freeGb }} GB。
              Windows 会自动管理缓存，这里只帮助定位占用较高的程序。
            </p>
            <div class="memory-actions">
              <el-button size="small" @click="openTaskManager">打开任务管理器</el-button>
            </div>
            <div v-for="process in memoryInfo.processes" :key="`${process.pid}-${process.name}`" class="row-item">
              <div class="advanced-item-main">
                <strong>{{ process.name }}</strong>
                <span class="item-path">{{ process.executablePath || '系统未提供程序位置' }}</span>
                <p class="advanced-summary">{{ process.plainSummary }}</p>
              </div>
              <span class="muted">PID {{ process.pid }}</span>
              <span class="tone-caution">{{ process.memoryMb }} MB</span>
              <el-button
                size="small"
                :disabled="!process.executablePath"
                @click="showItemLocation(process.executablePath)"
              >
                查找位置
              </el-button>
            </div>
          </template>
        </template>

        <template v-else-if="active === 'reports'">
          <div class="panel-title">报告导出</div>
          <p class="panel-note">保存本次大文件和重复文件分析，方便离线查看、前后对比或请他人协助判断。报告包含完整文件路径，不会执行清理，分享前请检查隐私信息。</p>
          <div class="row-item">
            <span>导出当前分析报告</span>
            <el-button size="small" :loading="reportLoading" @click="exportReport('HTML')">导出 HTML</el-button>
            <el-button size="small" :loading="reportLoading" @click="exportReport('CSV')">导出 CSV</el-button>
          </div>
          <div v-if="reportLoading" class="report-progress">
            <el-progress :percentage="100" :indeterminate="true" :duration="2" :show-text="false" />
          </div>
          <p v-if="reportMessage" class="muted">{{ reportMessage }}</p>
        </template>

        <template v-else-if="active === 'schedule'">
          <div class="panel-title">定期清理</div>
          <div class="row-item">
            <span>启用定时自动清理</span>
            <el-tag :type="scheduleRegistered ? 'success' : 'info'">
              {{ scheduleRegistered == null ? '系统任务状态未知' : scheduleRegistered ? '系统任务已登记' : '系统任务未登记' }}
            </el-tag>
            <el-switch v-model="scheduleEnabled" :loading="scheduleSaving" @change="saveSchedule" />
            <el-button v-if="!scheduleEnabled && scheduleRegistered" size="small" :loading="scheduleSaving" @click="saveSchedule">移除残留任务</el-button>
          </div>
          <div class="row-item schedule-frequency-row">
            <span>频率</span>
            <el-select v-model="scheduleFrequency" size="small" :disabled="scheduleSaving" @change="saveSchedule">
              <el-option label="每天" value="每天" />
              <el-option label="每周" value="每周" />
              <el-option label="每月" value="每月" />
            </el-select>
          </div>
          <p v-if="scheduleMessage" class="muted">{{ scheduleMessage }}</p>
          <section class="schedule-journal" aria-labelledby="schedule-journal-title">
            <div class="schedule-journal-head">
              <div>
                <strong id="schedule-journal-title">清理日记</strong>
                <span>只记录主页低风险日常清理</span>
              </div>
              <el-button size="small" @click="loadScheduleHistory">刷新记录</el-button>
            </div>
            <p v-if="scheduleHistoryError" role="alert">{{ scheduleHistoryError }}</p>
            <div v-else class="schedule-journal-stats">
              <span>累计处理 <strong>{{ scheduleHistory.totalCount }}</strong> 项</span>
              <span>累计释放 <strong>{{ formatBytes(scheduleHistory.totalBytes) }}</strong></span>
            </div>
            <p v-if="scheduleHistory.historyComplete === false" class="muted">累计从旧版仍保留的记录开始，更早已丢弃的明细无法恢复。</p>
            <el-empty v-if="!scheduleHistoryError && !scheduleHistory.runs.length" description="还没有定期清理记录" />
            <div v-if="!scheduleHistoryError && scheduleHistory.runs.length" class="schedule-journal-list">
              <div v-for="run in scheduleHistory.runs.slice(0, 8)" :key="`${run.completedAt}-${run.drive}`" class="schedule-journal-row">
                <span>{{ new Date(run.completedAt).toLocaleString('zh-CN', { hour12: false }) }}</span>
                <span>{{ run.drive }} · {{ run.status === 'failed' ? '执行失败' : `${run.status === 'cancelled' ? '已停止，' : ''}处理 ${run.count} 项${run.failed ? `，${run.failed} 项未处理` : ''}` }}</span>
                <strong>{{ run.status === 'failed' ? run.error : formatBytes(run.bytes) }}</strong>
              </div>
            </div>
          </section>
        </template>

        <template v-else-if="active === 'rules'">
          <div class="panel-title">清理规则更新</div>
          <el-skeleton v-if="loading" :rows="3" animated />
          <template v-else>
            <p class="panel-note">规则包必须通过内置公钥验签和全部安全校验，选择后只显示变化，不会自动启用。应用或回滚后都需要重新扫描。</p>
            <el-alert
              v-if="ruleUpdateStatus.error"
              type="warning"
              :closable="false"
              title="外部规则未能通过校验，当前已自动使用内置规则。"
              :description="ruleUpdateStatus.error"
              show-icon
            />
            <div class="row-item">
              <div class="advanced-item-main">
                <strong>{{ ruleUpdateStatus.source === 'signed-update' ? '已签名更新规则' : '软件内置规则' }}</strong>
                <span class="muted">版本 {{ ruleUpdateStatus.version || '未知' }} · {{ ruleUpdateStatus.ruleCount }} 条规则</span>
                <span class="item-path">验签密钥：{{ ruleUpdateStatus.keyId }}</span>
              </div>
              <el-button size="small" :loading="ruleUpdateLoading" @click="selectRuleUpdate">选择规则包</el-button>
              <el-button
                size="small"
                :disabled="!ruleUpdateStatus.canRollback"
                :loading="ruleUpdateLoading"
                @click="rollbackRuleUpdate"
              >
                回滚规则
              </el-button>
            </div>
            <div v-if="ruleUpdateStatus.previousVersion" class="rule-previous muted">
              可回滚版本：{{ ruleUpdateStatus.previousVersion }}
            </div>

            <section v-if="ruleUpdatePreview" class="rule-preview">
              <div class="rule-preview-heading">
                <div>
                  <strong>待应用版本 {{ ruleUpdatePreview.version }}</strong>
                  <p>共 {{ ruleUpdatePreview.ruleCount }} 条规则，签名已通过。</p>
                </div>
                <el-button type="primary" size="small" :loading="ruleUpdateLoading" @click="applyRuleUpdate">确认应用</el-button>
              </div>
              <div class="rule-change-summary">
                <el-tag type="success">新增 {{ ruleUpdatePreview.changes.added.length }}</el-tag>
                <el-tag type="warning">修改 {{ ruleUpdatePreview.changes.changed.length }}</el-tag>
                <el-tag type="danger">移除 {{ ruleUpdatePreview.changes.removed.length }}</el-tag>
                <el-tag type="info">未变 {{ ruleUpdatePreview.changes.unchangedCount }}</el-tag>
              </div>
              <details v-if="ruleUpdatePreview.changes.added.length">
                <summary>查看新增规则</summary>
                <div v-for="item in ruleUpdatePreview.changes.added" :key="`added-${item.id}`" class="rule-change-item">
                  <strong>{{ item.label }}</strong>
                  <span>{{ item.id }} · v{{ item.revision }} · {{ item.risk === 'safe' ? '低风险' : '需确认' }}</span>
                </div>
              </details>
              <details v-if="ruleUpdatePreview.changes.changed.length">
                <summary>查看修改规则</summary>
                <div v-for="item in ruleUpdatePreview.changes.changed" :key="`changed-${item.id}`" class="rule-change-item">
                  <strong>{{ item.label }}</strong>
                  <span>
                    {{ item.id }} · v{{ item.beforeRevision }} → v{{ item.afterRevision }} ·
                    {{ item.beforeRisk === 'safe' ? '低风险' : '需确认' }} → {{ item.afterRisk === 'safe' ? '低风险' : '需确认' }}
                  </span>
                </div>
              </details>
              <details v-if="ruleUpdatePreview.changes.removed.length">
                <summary>查看移除规则</summary>
                <div v-for="item in ruleUpdatePreview.changes.removed" :key="`removed-${item.id}`" class="rule-change-item">
                  <strong>{{ item.label }}</strong>
                  <span>{{ item.id }} · v{{ item.revision }}</span>
                </div>
              </details>
            </section>
          </template>
        </template>

        <template v-else-if="active === 'ai'">
          <section class="ai-setup-guide" aria-labelledby="ai-guide-title">
            <div id="ai-guide-title" class="panel-title">先了解怎么用</div>
            <ol class="ai-guide-steps">
              <li><strong>先用本地解释</strong><span>无需填写 API，常见软件、文件类型和路径会自动识别。</span></li>
              <li><strong>看不懂时再用 AI</strong><span>开启 AI 并填写模型 API，可补充更自然、更具体的用途说明。</span></li>
              <li><strong>陌生名称需要联网时</strong><span>再配置独立搜索服务；模型 API 和搜索 API 是两个不同的密钥。</span></li>
            </ol>
            <p class="ai-guide-note"><strong>日常建议：</strong>优先使用下方预设，保存后点击“测试已保存设置”。各服务的免费额度和收费方式以官网为准。</p>
            <p class="ai-guide-note"><strong>隐私说明：</strong>只发送脱敏后的软件线索和文件类型，不发送完整路径、个人文件名或文件正文。</p>
            <div class="ai-local-status">
              <span>本地识别和清理风险保护无需 API，始终启用。</span>
              <el-tag type="success" effect="dark">本机运行</el-tag>
            </div>
          </section>
          <div class="ai-settings-divider" aria-hidden="true"></div>
          <AiSettings />
        </template>
      </div>
    </section>
  </main>
</template>

<style scoped>
.advanced-body {
  position: relative;
  z-index: 1;
  flex: 1;
  max-width: 1080px;
  width: 100%;
  margin: 0 auto;
}
.readable-workspace .advanced-body { max-width: 1480px; }
.readable-workspace .advanced-panel { box-shadow: none; padding: 18px; }

.advanced-body h1 {
  margin: 10px 0 8px;
  font-size: 32px;
}

.advanced-body > p {
  margin: 0;
}

.feature-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin-top: 24px;
}

.feature-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 16px;
  min-height: 118px;
  background: #ffffff;
  border: 1px solid var(--line);
  border-radius: 8px;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}

.feature-card.active {
  border-color: #74d6e6;
  box-shadow: 0 10px 28px rgba(55, 125, 160, 0.1);
}

.feature-card strong {
  font-size: 15px;
}

.feature-card span {
  font-size: 12px;
  color: var(--muted);
  line-height: 1.5;
}

.advanced-panel {
  margin-top: 16px;
  padding: 20px;
  box-shadow: 0 16px 36px rgba(45, 75, 109, 0.07);
}

.panel-title {
  margin-bottom: 10px;
  font-size: 18px;
  font-weight: 800;
  color: var(--text);
}

.panel-note {
  margin: -2px 0 10px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.5;
}

.ai-setup-guide {
  padding: 16px 18px;
  border: 1px solid #ccece4;
  border-left: 4px solid var(--green);
  border-radius: 8px;
  background: #f7fcfa;
}

.ai-guide-steps {
  display: grid;
  gap: 10px;
  margin: 0;
  padding-left: 22px;
}

.ai-guide-steps li {
  padding-left: 3px;
  color: var(--text);
}

.ai-guide-steps span {
  display: block;
  margin-top: 2px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.5;
}

.ai-guide-note {
  margin: 12px 0 0;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.55;
}

.ai-local-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid #dcece7;
  font-size: 13px;
}

.ai-settings-divider {
  height: 1px;
  margin: 22px 0;
  background: #e7edf4;
}

.memory-actions {
  margin-bottom: 10px;
}

.row-item {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 11px 0;
  border-top: 1px solid #e7edf4;
}

.row-item:first-of-type {
  border-top: 0;
}

.row-item > span:first-child {
  flex: 1;
  min-width: 0;
}

.schedule-frequency-row {
  gap: 24px;
}

.schedule-frequency-row > span:first-child {
  flex: 0 0 48px;
}

.schedule-frequency-row .el-select {
  width: 180px;
}

.schedule-journal {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid #e7edf4;
}

.schedule-journal-head,
.schedule-journal-row,
.schedule-journal-stats {
  display: flex;
  align-items: center;
  gap: 12px;
}

.schedule-journal-head {
  justify-content: space-between;
}

.schedule-journal-head div {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.schedule-journal-head span,
.schedule-journal-stats,
.schedule-journal-row {
  color: var(--muted);
  font-size: 12px;
}

.schedule-journal-stats {
  margin: 12px 0;
  padding: 10px 12px;
  border-radius: 7px;
  background: #f7f9fc;
}

.schedule-journal-stats strong {
  color: var(--text);
  font-size: 15px;
}

.schedule-journal-list {
  display: flex;
  flex-direction: column;
}

.schedule-journal-row {
  justify-content: space-between;
  padding: 9px 0;
  border-top: 1px solid #e7edf4;
  gap: 14px;
}

.schedule-journal-row strong {
  color: var(--text);
  white-space: nowrap;
}

.advanced-entry + .advanced-entry {
  border-top: 1px solid #e7edf4;
}

.advanced-item-main {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}

.advanced-item-main strong {
  font-size: 14px;
}

.item-path {
  overflow: hidden;
  color: var(--muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.advanced-summary {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
}

.advanced-entry > .advanced-summary {
  margin: -4px 0 10px;
}

.duplicate-copies {
  display: flex;
  width: 100%;
  flex-direction: column;
  margin: 0 0 12px;
  padding: 4px 12px;
  border: 1px solid rgba(69, 240, 168, 0.18);
  border-radius: 8px;
  background: #f7f9fc;
}

.duplicate-copy {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-top: 1px solid #e7edf4;
}

.duplicate-copy:first-child {
  border-top: 0;
}

.duplicate-list{--data-columns:minmax(300px,1fr) 130px 120px 214px;--data-min-width:860px}
.duplicate-group{min-width:var(--data-min-width)}
.duplicate-name{display:flex;align-items:flex-start;gap:10px;min-width:0}
.duplicate-copies.data-table{--data-columns:minmax(300px,1fr) 105px 105px 64px;--data-min-width:700px;display:block;width:calc(100% - 32px);margin:0 16px 16px;padding:0;background:#f9fbfd;font-size:13px;line-height:1.6}
.duplicate-copy.data-row{display:grid;align-items:start;gap:16px;padding:16px}
.duplicate-copies :deep(.el-radio){margin-right:0}
.large-file-list{--data-columns:minmax(340px,1fr) 75px 120px 214px;--data-min-width:820px}
.large-title-row{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px}.large-title-row .panel-title{margin-bottom:0}
.leftover-list{--data-columns:minmax(230px,1.5fr) 110px minmax(220px,1.5fr) 215px;--data-min-width:830px}

.report-progress {
  margin-top: 12px;
}

.rule-previous {
  margin: 2px 0 12px;
  font-size: 12px;
}

.rule-preview {
  margin-top: 16px;
  padding: 14px;
  border: 1px solid rgba(69, 240, 168, 0.25);
  border-radius: 8px;
  background: #f7f9fc;
}

.rule-preview-heading,
.rule-change-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.rule-preview-heading p {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: 12px;
}

.rule-change-summary {
  justify-content: flex-start;
  flex-wrap: wrap;
  margin: 14px 0;
}

.rule-preview details {
  padding: 9px 0;
  border-top: 1px solid #e7edf4;
}

.rule-preview summary {
  color: var(--blue);
  cursor: pointer;
  font-size: 13px;
  font-weight: 700;
}

.rule-change-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 0 0 14px;
  font-size: 12px;
}

.rule-change-item span {
  color: var(--muted);
}

.recycle-retention,
.recycle-progress {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 12px 0;
}

.recycle-retention .el-select {
  width: 150px;
}

.recycle-progress {
  align-items: stretch;
  flex-direction: column;
  color: var(--muted);
  font-size: 12px;
}

@media (max-width: 760px) {
  .feature-grid {
    grid-template-columns: repeat(2, 1fr);
  }

  .row-item,
  .duplicate-copy {
    align-items: flex-start;
    flex-wrap: wrap;
  }

  .schedule-frequency-row {
    gap: 10px;
  }

  .ai-local-status {
    align-items: flex-start;
    flex-direction: column;
  }

  .schedule-frequency-row .el-select {
    flex: 1;
    min-width: 180px;
  }

  .advanced-item-main {
    flex-basis: 100%;
  }

}
</style>
