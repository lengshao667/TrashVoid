<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { actionError } from '../utils/file-action-copy.mjs'

const props = defineProps({ item: Object, applicationId: String, category: Object, test: Boolean, disabled: Boolean })
const api = window.trashVoidAPI
const choices = [
  { id: 'codex', name: 'Codex', setup: '在 Codex 中登录 ChatGPT。' },
  { id: 'doubao', name: '豆包', setup: '安装豆包 CLI 后，运行 doubao login。' },
  { id: 'workbuddy', name: 'WorkBuddy', setup: '安装 CodeBuddy CLI，并登录你的 WorkBuddy 账号。' },
  { id: 'dsh', name: 'DeepSeek Harness (DSH)', setup: 'DSH 的命令行模式需要可用的模型凭据。请先在 DSH 中配置，再测试连接。' },
  { id: 'claude', name: 'Claude Code', setup: '安装 Claude Code 后，运行 claude auth login。' },
  { id: 'custom', name: '自定义助手', setup: '先用下方提示词让助手启动本机接口，再填写它给的端口。' }
]
const preference = 'trashvoid-assistant-provider'
const customPortKey = 'trashvoid-custom-assistant-port'
const customPort = ref(localStorage.getItem(customPortKey) || '')
const selected = ref(localStorage.getItem(preference) || 'codex')
const assistant = computed(() => choices.find(choice => choice.id === selected.value) || choices[0])
const busy = ref(false)
const answer = ref(null)
const error = ref('')
const labels = ['这是什么', '删了会怎样', '判断依据']
const resultRows = computed(() => {
  const rows = (answer.value?.text || '').split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
  return labels.map(label => {
    const row = rows.find(line => line.startsWith(label + '：') || line.startsWith(label + ':'))
    return { label, text: row?.slice(label.length + 1).trim() }
  }).filter(row => row.text)
})
let requestId = ''

const target = computed(() => {
  if (props.test) return { kind: 'test' }
  if (props.category) return { kind: 'category', name: props.category.name, description: props.category.reason }
  if (props.applicationId) return { kind: 'application', id: props.applicationId }
  return { kind: 'inspection', id: props.item?.id }
})

async function run() {
  if (busy.value || props.disabled) return
  const current = requestId = crypto.randomUUID()
  busy.value = true
  answer.value = null
  error.value = ''
  try {
    if (!api?.assistantRecognize) throw new Error('请更新 TrashVoid 后再连接助手。')
    const result = await api.assistantRecognize(current, target.value, assistant.value.id,
      assistant.value.id === 'custom' ? Number(customPort.value) : undefined)
    if (requestId === current) answer.value = result
  } catch (e) {
    if (requestId === current) error.value = actionError(e, '助手识别失败，请重试。')
  } finally {
    if (requestId === current) { requestId = ''; busy.value = false }
  }
}

function cancel() {
  if (requestId) api?.cancelAssistantRecognition?.(requestId)?.catch(() => {})
  requestId = ''
  busy.value = false
}

function saveCustomPort(event) {
  localStorage.setItem(customPortKey, event.target.value)
  answer.value = null
  error.value = ''
}

function changeAssistant() {
  answer.value = null
  error.value = ''
  if (props.test) localStorage.setItem(preference, assistant.value.id)
  else run()
}

watch(target, () => {
  cancel()
  changeAssistant()
}, { flush: 'sync' })
onMounted(() => { if (!props.test) run() })
onBeforeUnmount(cancel)
</script>

<template>
  <div v-if="test" class="assistant-settings">
    <div class="assistant-settings-row">
      <div>
        <label for="settings-assistant-picker">默认助手</label>
        <p class="assistant-note">{{ assistant.setup }}</p>
      </div>
      <select id="settings-assistant-picker" v-model="selected" class="assistant-select" :disabled="busy || disabled" @change="changeAssistant">
        <option v-for="choice in choices" :key="choice.id" :value="choice.id">{{ choice.name }}</option>
      </select>
    </div>
    <div v-if="assistant.id === 'custom'" class="assistant-settings-row">
      <div>
        <label for="assistant-custom-port">本机端口</label>
        <p class="assistant-note">仅连接 127.0.0.1 上的助手服务。</p>
      </div>
      <input id="assistant-custom-port" v-model="customPort" class="assistant-select" type="number" min="1024" max="65535" step="1"
        placeholder="例如 17862" :disabled="busy || disabled"
        @input="saveCustomPort" />
    </div>
    <div class="assistant-settings-row">
      <div>
        <strong>连接状态</strong>
        <p v-if="busy" class="assistant-note" role="status">{{ assistant.name }} 正在连接…</p>
        <p v-else-if="error" class="assistant-error" role="alert">{{ error }}</p>
        <p v-else-if="answer" class="assistant-connected" role="status">已连接 {{ assistant.name }}，可以开始识别。</p>
        <p v-else class="assistant-note">尚未测试</p>
      </div>
      <el-button v-if="busy" size="small" @click="cancel">取消</el-button>
      <el-button v-else size="small" :disabled="disabled" @click="run">测试连接</el-button>
    </div>
  </div>
  <section v-else class="assistant-inline" aria-label="AI 助手识别">
    <div class="assistant-controls">
      <select v-model="selected" class="assistant-select" aria-label="选择 AI 助手" :disabled="busy || disabled" @change="changeAssistant">
        <option v-for="choice in choices" :key="choice.id" :value="choice.id">{{ choice.name }}</option>
      </select>
      <el-button v-if="busy" size="small" @click="cancel">取消</el-button>
      <el-button v-else-if="!answer" size="small" :disabled="disabled" @click="run">重试</el-button>
    </div>
    <p v-if="busy" role="status">{{ assistant.name }} 正在识别…</p>
    <p v-else-if="error" class="assistant-error" role="alert">{{ error }}</p>
    <template v-else-if="answer">
      <dl v-if="resultRows.length === labels.length" class="assistant-result">
        <div v-for="row in resultRows" :key="row.label">
          <dt>{{ row.label }}</dt><dd>{{ row.text }}</dd>
        </div>
      </dl>
      <p v-else class="assistant-result">{{ answer.text }}</p>
    </template>

  </section>
</template>

<style scoped>
.assistant-settings-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 16px; padding: 12px 0; border-top: 1px solid var(--line); }
.assistant-settings-row > div { flex: 1 1 200px; min-width: 0; }
.assistant-settings label, .assistant-settings strong { font-weight: 600; }
.assistant-settings p { margin: 4px 0 0; font-size: 12px; overflow-wrap: anywhere; }
.assistant-settings .assistant-note { color: var(--muted); }
.assistant-connected { color: var(--accent); }
.assistant-select { min-height: 29px; max-width: 100%; padding: 2px 6px; border: 1px solid var(--line); border-radius: 5px; color: var(--text); background: white; }
.assistant-inline { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--line); color: var(--text); font-size: 13px; line-height: 1.7; }
.assistant-controls { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.assistant-inline p { margin: 8px 0 0; overflow-wrap: anywhere; }
.assistant-inline .assistant-note { color: var(--muted); font-size: 12px; }
.assistant-error { color: var(--red); }
.assistant-result { white-space: pre-wrap; }
dl.assistant-result { margin: 10px 0 0; display: grid; gap: 8px; }
.assistant-result dt { font-weight: 600; }
.assistant-result dd { margin: 0; overflow-wrap: anywhere; }
</style>
