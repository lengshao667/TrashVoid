<script setup>
import { onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'

const emit = defineEmits(['back'])

const props = defineProps({
  drive: { type: String, default: 'C:' }
})

const active = ref('duplicates')

const features = [
  { key: 'duplicates', name: '重复文件', icon: 'Files', desc: '找出内容一样的文件，只留一份。' },
  { key: 'apps', name: '软件管理', icon: 'FolderDelete', desc: '查看安装位置并打开系统卸载设置。' },
  { key: 'leftovers', name: '卸载残留', icon: 'CopyDocument', desc: '识别卸载后留下的可疑残留目录。' },
  { key: 'large', name: '全局大文件', icon: 'Search', desc: '全盘找最大的文件，按尺寸排个队。' },
  { key: 'recycle', name: '回收站', icon: 'Delete', desc: '查看回收站占用，确认后再永久清空。' },
  { key: 'memory', name: '内存占用', icon: 'Odometer', desc: '查看占用最高的进程，不做强制清空。' },
  { key: 'reports', name: '报告导出', icon: 'Document', desc: '把分析结果导出成 HTML 或 CSV。' },
  { key: 'schedule', name: '定期清理', icon: 'Clock', desc: '到点自动清理，用户可选开启。' },
  { key: 'ai', name: 'AI 解释设置', icon: 'MagicStick', desc: '让解释更懂你，也可完全离线。' }
]

const mockDuplicates = [
  { id: 'dup1', name: '照片备份副本.jpg', sizeGb: 1.2, count: 3 },
  { id: 'dup2', name: '项目压缩包.zip', sizeGb: 0.8, count: 2 },
  { id: 'dup3', name: '演示视频.mp4', sizeGb: 0.9, count: 2 }
]

const mockApps = [
  { name: '微信', sizeGb: 6.8, installed: '2024-03-12' },
  { name: 'QQ', sizeGb: 4.2, installed: '2023-11-05' },
  { name: 'Steam', sizeGb: 42.6, installed: '2022-06-18' }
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
const largeFiles = ref([])
const largeAnalysis = ref({ scannedFiles: 0, partial: false })
const apps = ref([])
const leftovers = ref([])
const recycleInfo = ref({ count: 0, bytes: 0, sizeGb: 0 })
const memoryInfo = ref({ totalGb: 0, usedGb: 0, freeGb: 0, processes: [] })
const leftoverToken = ref(null)
const loading = ref(false)
const reportGenerated = ref(false)
const deletingDuplicate = ref('')
const emptyingRecycleBin = ref(false)

const scheduleEnabled = ref(false)
const scheduleFrequency = ref('每周')
const scheduleMessage = ref('')
const aiEnabled = ref(localStorage.getItem('trashvoid-ai-enabled') !== 'false')

function remind() {
  ElMessage.info('这里是预览原型，真实桌面版会接入扫描与清理引擎。')
}

function openPath(targetPath) {
  if (targetPath && window.trashVoidAPI?.openPath) window.trashVoidAPI.openPath(targetPath)
  else remind()
}

function openUninstallSettings() {
  if (window.trashVoidAPI?.openUninstallSettings) window.trashVoidAPI.openUninstallSettings()
  else remind()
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

async function loadAnalysis() {
  if (!['duplicates', 'large', 'apps', 'leftovers', 'recycle', 'memory'].includes(active.value)) return
  loading.value = true
  try {
    if (active.value === 'duplicates' && window.trashVoidAPI?.findDuplicates) {
      const result = await window.trashVoidAPI.findDuplicates(props.drive)
      duplicates.value = result.groups || result
      duplicateToken.value = result.token || null
    } else if (active.value === 'large' && window.trashVoidAPI?.findLargeFiles) {
      const result = await window.trashVoidAPI.findLargeFiles(props.drive)
      largeFiles.value = result.items || result
      largeAnalysis.value = {
        scannedFiles: result.scannedFiles || largeFiles.value.length,
        partial: result.partial === true
      }
    } else if (active.value === 'apps' && window.trashVoidAPI?.listInstalledApps) {
      apps.value = await window.trashVoidAPI.listInstalledApps()
    } else if (active.value === 'leftovers' && window.trashVoidAPI?.findLeftovers) {
      const result = await window.trashVoidAPI.findLeftovers()
      leftovers.value = result.items || result
      leftoverToken.value = result.token || null
    } else if (active.value === 'recycle' && window.trashVoidAPI?.getRecycleBinInfo) {
      recycleInfo.value = await window.trashVoidAPI.getRecycleBinInfo()
    } else if (active.value === 'memory' && window.trashVoidAPI?.listMemoryProcesses) {
      memoryInfo.value = await window.trashVoidAPI.listMemoryProcesses()
    } else {
      duplicates.value = mockDuplicates
      largeFiles.value = mockLargeFiles
      apps.value = mockApps
      leftovers.value = mockLeftovers
    }
  } catch {
    ElMessage.error('分析失败，请稍后再试。')
  } finally {
    loading.value = false
  }
}

async function emptyRecycleBin() {
  try {
    await ElMessageBox.confirm(
      '清空后无法从回收站恢复。确认永久删除回收站中的全部内容吗？',
      '永久清空回收站',
      {
        type: 'warning',
        confirmButtonText: '永久清空',
        cancelButtonText: '取消'
      }
    )
  } catch {
    return
  }

  emptyingRecycleBin.value = true
  try {
    await window.trashVoidAPI.emptyRecycleBin()
    recycleInfo.value = await window.trashVoidAPI.getRecycleBinInfo()
    ElMessage.success('回收站已清空。')
  } catch {
    ElMessage.error('回收站清空失败，可能有文件正在使用或权限不足。')
  } finally {
    emptyingRecycleBin.value = false
  }
}

function openRecycleBin() {
  if (window.trashVoidAPI?.openRecycleBin) window.trashVoidAPI.openRecycleBin()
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
  if (!duplicateToken.value || !window.trashVoidAPI?.trashDuplicates) return remind()
  try {
    await ElMessageBox.confirm(`将重复组中除第一份外的 ${group.count - 1} 个文件移入回收站，是否继续？`, '确认清理重复文件', { type: 'warning' })
  } catch {
    return
  }

  deletingDuplicate.value = group.id
  try {
    const result = await window.trashVoidAPI.trashDuplicates(duplicateToken.value, group.id)
    if (result.count > 0) {
      duplicates.value = duplicates.value.filter((item) => item.id !== group.id)
      ElMessage.success(`已移入回收站 ${result.count} 个文件。`)
    } else {
      ElMessage.warning('没有文件被移入回收站。')
    }
  } catch {
    ElMessage.error('重复文件清理失败。')
  } finally {
    deletingDuplicate.value = ''
  }
}

watch(active, loadAnalysis, { immediate: true })
watch(aiEnabled, (enabled) => localStorage.setItem('trashvoid-ai-enabled', String(enabled)))

onMounted(async () => {
  if (!window.trashVoidAPI?.getSchedule) return
  try {
    const schedule = await window.trashVoidAPI.getSchedule()
    scheduleEnabled.value = schedule.enabled
    scheduleFrequency.value = schedule.frequency
  } catch {
    scheduleMessage.value = '无法读取定期清理设置。'
  }
})

async function saveSchedule() {
  if (!window.trashVoidAPI?.setSchedule) return
  try {
    await window.trashVoidAPI.setSchedule({
      enabled: scheduleEnabled.value,
      frequency: scheduleFrequency.value,
      drive: props.drive
    })
    scheduleMessage.value = scheduleEnabled.value ? '已保存定期清理计划。' : '已关闭定期清理计划。'
  } catch {
    scheduleEnabled.value = false
    scheduleMessage.value = '计划保存失败，可能需要系统权限。'
  }
}

async function exportReport(format) {
  let report = {
    drive: props.drive,
    generatedAt: new Date().toISOString(),
    largeFiles: largeFiles.value,
    duplicates: duplicates.value
  }
  if (window.trashVoidAPI?.getReportData) report = await window.trashVoidAPI.getReportData(props.drive)

  const content = format === 'CSV'
    ? [
        '类型,名称,路径,大小GB,数量',
        ...report.largeFiles.map((item) => [
          '大文件', item.name, item.path, item.sizeGb, 1
        ].map(escapeCsv).join(',')),
        ...report.duplicates.map((item) => [
          '重复文件', item.name, item.files.join(' | '), item.sizeGb, item.count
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
  reportGenerated.value = true
}
</script>

<template>
  <main class="page advanced-page">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">TV</span> TrashVoid</div>
      <el-button text @click="$emit('back')">回到主流程</el-button>
    </header>

    <section class="advanced-body">
      <h1>进阶模式</h1>
      <p class="muted">想折腾得更深入就来这里，新手主流程不受影响。</p>

      <div class="feature-grid">
        <button
          v-for="f in features"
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
        <template v-if="active === 'duplicates'">
          <div class="panel-title">重复文件</div>
          <el-skeleton v-if="loading" :rows="3" animated />
          <div v-else-if="duplicates.length === 0" class="muted">没有找到重复文件。</div>
          <div v-for="d in duplicates" v-else :key="d.id" class="row-item">
            <span>{{ d.name }}</span>
            <span class="muted">{{ d.count }} 份 / {{ d.sizeGb }} GB</span>
            <el-button size="small" :loading="deletingDuplicate === d.id" @click="removeDuplicateGroup(d)">移入回收站</el-button>
          </div>
        </template>

        <template v-else-if="active === 'apps'">
          <div class="panel-title">已安装软件</div>
          <p class="panel-note">这是 Windows 登记的程序清单；发布者或大小未知时，不代表它有问题，请先查看位置和卸载入口。</p>
          <div v-if="apps.length === 0" class="muted">没有读取到已安装软件。</div>
          <div v-for="a in apps" v-else :key="a.id || a.name" class="row-item">
            <span>{{ a.name }}</span>
            <span class="muted">{{ a.version || '版本未知' }}</span>
            <span class="muted">{{ a.publisher || '发布者未知' }}</span>
            <span class="muted">{{ a.sizeGb ? `${a.sizeGb} GB` : '大小未知' }}</span>
            <el-button size="small" @click="openPath(a.location)">查看位置</el-button>
            <el-button size="small" @click="openUninstallSettings">打开卸载设置</el-button>
          </div>
        </template>

        <template v-else-if="active === 'leftovers'">
          <div class="panel-title">残留清理</div>
          <div v-if="leftovers.length === 0" class="muted">没有发现可疑残留。</div>
          <div v-for="l in leftovers" v-else :key="l.id || l.name" class="row-item">
            <span>{{ l.name }}</span>
            <span class="muted">{{ l.sizeMb ? `${l.sizeMb} MB` : '待确认' }}</span>
            <el-button size="small" @click="openPath(l.path)">查看位置</el-button>
            <el-button size="small" @click="removeLeftover(l)">移入回收站</el-button>
          </div>
        </template>

        <template v-else-if="active === 'large'">
          <div class="panel-title">全局大文件</div>
          <el-skeleton v-if="loading" :rows="3" animated />
          <div v-else-if="largeFiles.length === 0" class="muted">没有找到可显示的大文件。</div>
          <template v-else>
            <p class="panel-note">
              已从 {{ drive }} 根目录检查 {{ largeAnalysis.scannedFiles }} 个文件；
              {{ largeAnalysis.partial ? '达到时间或数量上限，当前结果为部分统计。' : '本次扫描已完成。' }}
            </p>
            <div v-for="f in largeFiles" :key="f.id" class="row-item">
              <span>{{ f.name }}</span>
              <span class="muted">{{ f.path }}</span>
              <span class="tone-caution">{{ f.sizeGb }} GB</span>
              <el-button size="small" @click="openPath(f.path)">查找位置</el-button>
            </div>
          </template>
        </template>

        <template v-else-if="active === 'recycle'">
          <div class="panel-title">回收站管理</div>
          <el-skeleton v-if="loading" :rows="2" animated />
          <template v-else>
            <p class="panel-note">清空是永久删除操作，建议先打开回收站确认内容。</p>
            <div class="row-item">
              <span>当前用户回收站</span>
              <span class="muted">{{ recycleInfo.count }} 项</span>
              <span class="tone-caution">{{ recycleInfo.sizeGb }} GB</span>
              <el-button size="small" @click="openRecycleBin">打开回收站</el-button>
              <el-button
                size="small"
                type="danger"
                :disabled="recycleInfo.count === 0"
                :loading="emptyingRecycleBin"
                @click="emptyRecycleBin"
              >
                永久清空
              </el-button>
            </div>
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
              <span>{{ process.name }}</span>
              <span class="muted">PID {{ process.pid }}</span>
              <span class="tone-caution">{{ process.memoryMb }} MB</span>
            </div>
          </template>
        </template>

        <template v-else-if="active === 'reports'">
          <div class="panel-title">报告导出</div>
          <div class="row-item">
            <span>导出当前分析报告</span>
            <el-button size="small" @click="exportReport('HTML')">导出 HTML</el-button>
            <el-button size="small" @click="exportReport('CSV')">导出 CSV</el-button>
          </div>
          <p v-if="reportGenerated" class="muted">报告已生成并下载。</p>
        </template>

        <template v-else-if="active === 'schedule'">
          <div class="panel-title">定期清理</div>
          <div class="row-item">
            <span>启用定时自动清理</span>
            <el-switch v-model="scheduleEnabled" @change="saveSchedule" />
          </div>
          <div class="row-item">
            <span>频率</span>
            <el-select v-model="scheduleFrequency" size="small" @change="saveSchedule">
              <el-option label="每天" value="每天" />
              <el-option label="每周" value="每周" />
              <el-option label="每月" value="每月" />
            </el-select>
          </div>
          <p v-if="scheduleMessage" class="muted">{{ scheduleMessage }}</p>
        </template>

        <template v-else-if="active === 'ai'">
          <div class="panel-title">AI 解释设置</div>
          <div class="row-item">
            <span>使用 AI 补充解释</span>
            <el-switch v-model="aiEnabled" />
          </div>
          <p class="muted">默认本地规则先行，没有网络也能用。</p>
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
  max-width: 980px;
  width: 100%;
  margin: 0 auto;
}

.advanced-body h1 {
  margin: 10px 0 8px;
  font-size: 32px;
}

.advanced-body > p {
  margin: 0;
}

.feature-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
  margin-top: 24px;
}

.feature-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 16px;
  background: rgba(12, 24, 48, 0.82);
  border: 1px solid var(--line);
  border-radius: 8px;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}

.feature-card.active {
  border-color: var(--green);
  box-shadow: 0 0 0 1px var(--green);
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
}

.panel-title {
  margin-bottom: 10px;
  font-size: 18px;
  font-weight: 800;
  color: var(--green-soft);
}

.panel-note {
  margin: -2px 0 10px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.5;
}

.memory-actions {
  margin-bottom: 10px;
}

.row-item {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 11px 0;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}

.row-item:first-of-type {
  border-top: 0;
}

.row-item > span:first-child {
  flex: 1;
  min-width: 0;
}
</style>
