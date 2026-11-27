<script setup>
import { onMounted, ref, watch } from 'vue'
import { ElButton, ElInputNumber, ElMessage, ElOption, ElSelect, ElSwitch } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/switch/style/css'
import 'element-plus/es/components/input-number/style/css'
import 'element-plus/es/components/select/style/css'
import 'element-plus/es/components/option/style/css'

const enabled = ref(true)
const thresholdGb = ref(20)
const drive = ref('C:')
const drives = ref([])
const loading = ref(true)
const saving = ref(false)
const startupAvailable = ref(false)
const startupEnabled = ref(false)
const startupSaving = ref(false)
const api = window.trashVoidAPI

async function loadDrives() {
  if (!api?.listDrives) return
  try {
    const list = await api.listDrives()
    const letters = (Array.isArray(list) ? list : [])
      .map((item) => String(item?.letter || item?.drive || '').trim())
      .filter((letter) => /^[A-Za-z]:$/.test(letter))
      .map((letter) => letter.toUpperCase())
    drives.value = [...new Set(letters)]
  } catch { drives.value = [] }
}

async function load() {
  await loadDrives()
  if (!api?.spaceAlertSettings) { loading.value = false; return }
  try {
    const value = await api.spaceAlertSettings()
    enabled.value = value.settings?.enabled !== false
    thresholdGb.value = Number(value.settings?.thresholdGb) || 20
    drive.value = String(value.settings?.drive || value.drive || 'C:').toUpperCase()
    const startup = await api.startupSettings?.().catch(() => null)
    startupAvailable.value = startup?.available === true
    startupEnabled.value = startup?.enabled === true
  } finally { loading.value = false }
}

async function saveStartup(value) {
  startupSaving.value = true
  try {
    const result = await api.setStartup(value)
    startupEnabled.value = result.enabled === true
    if (startupEnabled.value !== value) ElMessage.error('Windows 没有应用这次开机启动设置。')
  } catch (error) { ElMessage.error(error.message || '开机启动设置没有保存。') }
  finally { startupSaving.value = false }
}

async function testAlert() {
  // The button exists so the reminder can be checked without waiting for the disk
  // to fill up; it shows the same card the real check would.
  try { await api?.testSpaceAlert?.() } catch (error) { ElMessage.error(error?.message || '提醒没能弹出来，请稍后重试。') }
}

async function save() {
  if (!api?.setSpaceAlert || saving.value) return
  saving.value = true
  try {
    const result = await api.setSpaceAlert({
      enabled: enabled.value,
      thresholdGb: Number(thresholdGb.value) || 20,
      drive: drive.value
    })
    const next = result?.settings || result || {}
    enabled.value = next.enabled !== false
    thresholdGb.value = Number(next.thresholdGb) || thresholdGb.value
    drive.value = String(next.drive || result?.drive || drive.value)
    ElMessage.success(enabled.value ? '已保存，剩余空间低于这个值时会提醒一次。' : '已关闭空间提醒。')
  } catch (error) { ElMessage.error(error.message || '设置没有保存成功。') }
  finally { saving.value = false }
}

watch([enabled, thresholdGb, drive], () => { if (!loading.value) save() })
onMounted(load)
</script>

<template>
  <section class="space-alert-settings" aria-label="空间提醒">
    <div class="alert-head">
      <strong>空间不足时提醒</strong>
      <ElSwitch v-model="enabled" :disabled="loading" />
    </div>
    <p class="alert-hint">剩余空间低于设定值时弹一次提醒卡片，点一下就能打开清理页；同一次提醒 6 小时内不会重复弹。</p>
    <div class="alert-row">
      <span>当</span>
      <ElSelect v-model="drive" :disabled="loading || !enabled" size="small" class="alert-drive" aria-label="提醒哪个磁盘">
        <ElOption v-for="letter in drives" :key="letter" :label="letter" :value="letter" />
      </ElSelect>
      <span>剩余空间低于</span>
      <ElInputNumber v-model="thresholdGb" :min="1" :max="500" :step="1" :disabled="loading || !enabled" size="small" controls-position="right" />
      <span>GB 时提醒</span>
      <ElButton size="small" :disabled="loading" @click="testAlert">测试提醒</ElButton>
    </div>
    <div v-if="startupAvailable" class="alert-head startup-row">
      <strong>登录 Windows 时打开 TrashVoid</strong>
      <ElSwitch :model-value="startupEnabled" :disabled="startupSaving" aria-label="登录 Windows 时打开 TrashVoid" @change="saveStartup" />
    </div>
    <p v-if="startupAvailable" class="alert-hint">开启后，登录时自动打开软件并检查磁盘空间。关闭窗口后仍会在托盘检查，从托盘菜单退出才会停止提醒。</p>
  </section>
</template>

<style scoped>
.startup-row{margin-top:16px}
.space-alert-settings{padding:14px 0;border-block:1px solid var(--line);font-size:13px;margin:12px 0}
.alert-head{display:flex;align-items:center;justify-content:space-between;gap:12px}
.alert-hint{font-size:12px;line-height:1.65;color:var(--muted);margin:6px 0 10px}
.alert-row{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--muted);flex-wrap:wrap}
.alert-drive{width:76px}
.alert-row .el-button{margin-left:2px}
</style>
