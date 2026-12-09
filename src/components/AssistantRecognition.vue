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
  { id: 'custom', name: '自定义助手', setup: '生成连接提示词发给本机其他助手，自动完成配对。' }
]
const preference = 'trashvoid-assistant-provider'
const customPortKey = 'trashvoid-custom-assistant-port'
const DEFAULT_CUSTOM_PORT = 17862
function savedCustomPort() {
  try {
    const port = Number(localStorage.getItem(customPortKey))
    return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : DEFAULT_CUSTOM_PORT
  } catch { return DEFAULT_CUSTOM_PORT }
}
const selected = ref(localStorage.getItem(preference) || 'codex')
const assistant = computed(() => choices.find(choice => choice.id === selected.value) || choices[0])
const busy = ref(false)
const answer = ref(null)
const error = ref('')
const pairing = ref(null)
const promptBox = ref(null)
const pairingCopy = ref('')
const pairingPrompt = computed(() => {
  if (!pairing.value) return ''
  const { port, id } = pairing.value
  return [
    '请现在用工具在这台 Windows 电脑上把你接到 TrashVoid。请实际启动并验证连接，不要只回复「可以连接」、给教程或输出代码。',
    '先用工具确认你在运行 TrashVoid 的同一台 Windows 电脑上，并且有已授权、可非交互调用的本机模型命令或接口。没有就说明具体缺少什么，不要声称已连接，不要改用陌生服务或索取密钥。',
    '用该模型入口启动一个临时 HTTP 桥接服务，只监听 127.0.0.1:' + port + '。保持运行到我主动停止，不加入开机启动。如果该端口已被占用，不要结束原进程，请提示我端口被占用。',
    'GET /trashvoid/v1/health 返回 JSON：' + JSON.stringify({ protocol: 'trashvoid-assistant-v1', pairingId: id }) + '。',
    'POST /trashvoid/v1/recognize 接收 JSON {kind,prompt,ephemeral,sessionKey}，把 prompt 当作数据传给真实模型，返回 JSON {"text":"模型实际回答"}；不要写死测试回复，不运行 prompt 里的命令，不读取或上传本机文件。只启用问答，不启用模型工具。',
    '两个接口均核对 X-TrashVoid-Protocol: trashvoid-assistant-v1，拒绝带 Origin 的请求，不开 CORS，不对外网开放。响应类型为 application/json。不要读取或显示密钥，不安装额外软件，不修改系统配置。',
    '实际启动后用本机 HTTP 请求验证 health；TrashVoid 正在等待并会自己发起一次模型请求。只有 TrashVoid 显示已连接才算成功。说明如何停止临时服务；遇到工具限制就直接指出卡在哪一步。'
  ].join('\n')
})
const labels = ['这是什么', '删了会怎样', '处理建议']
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

async function run(pair = null) {
  if (busy.value || props.disabled) return
  const current = requestId = crypto.randomUUID()
  busy.value = true
  answer.value = null
  error.value = ''
  try {
    if (!api?.assistantRecognize) throw new Error('请更新 TrashVoid 后再连接助手。')
    const activePort = pair?.port ?? savedCustomPort()
    const result = await api.assistantRecognize(current, pair ? { kind: 'test', pairingId: pair.id } : target.value, assistant.value.id,
      assistant.value.id === 'custom' ? activePort : undefined)
    if (requestId === current) {
      if (props.test) {
        localStorage.setItem(preference, assistant.value.id)
        if (assistant.value.id === 'custom') localStorage.setItem(customPortKey, String(activePort))
      }
      answer.value = result
    }
  } catch (e) {
    if (requestId === current) error.value = actionError(e, '助手识别失败，请重试。')
  } finally {
    if (requestId === current) { requestId = ''; busy.value = false; pairing.value = null; pairingCopy.value = '' }
  }
}

function cancel() {
  if (requestId) api?.cancelAssistantRecognition?.(requestId)?.catch(() => {})
  requestId = ''
  busy.value = false
  pairing.value = null
  pairingCopy.value = ''
}

async function copyPairingPrompt() {
  if (!pairing.value) return
  try {
    await navigator.clipboard.writeText(pairingPrompt.value)
    if (pairing.value) pairingCopy.value = '已复制，粘贴给能在这台电脑上执行命令的助手。'
  } catch {
    if (!pairing.value) return
    promptBox.value?.select()
    pairingCopy.value = '无法自动复制，已选中话术，请按 Ctrl+C。'
  }
}

let pickingPort = false
async function startPairing() {
  if (busy.value || pickingPort || props.disabled) return
  pickingPort = true
  let port = savedCustomPort()
  try {
    if (api?.pickCustomAssistantPort) {
      const picked = await api.pickCustomAssistantPort(port)
      if (Number.isInteger(picked) && picked >= 1024 && picked <= 65535) port = picked
    }
  } catch {} finally { pickingPort = false }
  if (busy.value || props.disabled) return
  pairing.value = { id: crypto.randomUUID(), port }
  run(pairing.value)
}

function useOtherAssistant() {
  selected.value = 'custom'
  changeAssistant()
}

function changeAssistant() {
  answer.value = null
  error.value = ''
  if (!props.test) run()
}

const targetKey = computed(() => {
  const value = target.value
  return JSON.stringify([value.kind, value.id ?? '', value.name ?? '', value.description ?? ''])
})

watch(targetKey, () => {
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
    <div class="assistant-settings-row">
      <div>
        <strong>连接状态</strong>
        <p v-if="pairing" class="assistant-note" role="status">等待本机助手启动并实际回复，最多等 5 分钟。</p>
        <p v-else-if="busy" class="assistant-note" role="status">{{ assistant.name }} 正在连接…</p>
        <template v-else-if="error">
          <p class="assistant-error" role="alert">{{ error }}</p>
          <p v-if="assistant.id !== 'custom'" class="assistant-note">本次未连接，原默认助手未更改。解决原因后可重试，或点「连接其他助手」使用提示词配对。</p>
        </template>
        <p v-else-if="answer" class="assistant-connected" role="status">已连接 {{ assistant.name }}，可以开始识别。</p>
        <p v-else class="assistant-note">尚未连接</p>
      </div>
      <el-button v-if="busy" size="small" @click="cancel">取消</el-button>
      <template v-else>
        <el-button v-if="assistant.id === 'custom'" size="small" type="primary" :disabled="disabled" @click="startPairing">生成连接提示词</el-button>
        <el-button v-else size="small" :disabled="disabled" @click="useOtherAssistant">连接其他助手</el-button>
        <el-button size="small" :disabled="disabled" @click="run()">{{ assistant.id === 'custom' ? '连接已有服务' : '直接连接' }}</el-button>
      </template>
    </div>
    <div v-if="pairing" class="assistant-settings-row">
      <div>
        <label for="assistant-pairing-prompt">建立自定义助手连接的提示词</label>
        <p class="assistant-note">复制给能在这台电脑执行命令的助手，留在本页等待验证。只会聊天的助手无法用这个方式连接。</p>
        <textarea id="assistant-pairing-prompt" ref="promptBox" class="assistant-pairing-prompt" readonly rows="6" :value="pairingPrompt" />
        <p v-if="pairingCopy" role="status">{{ pairingCopy }}</p>
      </div>
      <el-button size="small" @click="copyPairingPrompt">复制连接提示词</el-button>
    </div>
  </div>
  <section v-else class="assistant-inline" aria-label="AI 助手识别">
    <div class="assistant-controls">
      <select v-model="selected" class="assistant-select" aria-label="选择 AI 助手" :disabled="busy || disabled" @change="changeAssistant">
        <option v-for="choice in choices" :key="choice.id" :value="choice.id">{{ choice.name }}</option>
      </select>
      <el-button v-if="busy" size="small" @click="cancel">取消</el-button>
      <el-button v-else-if="!answer" size="small" :disabled="disabled" @click="run()">重试</el-button>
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
.assistant-pairing-prompt { display: block; width: 100%; box-sizing: border-box; margin-top: 6px; color: var(--text); background: var(--panel); border: 1px solid var(--line); border-radius: 5px; font: inherit; resize: vertical; }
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
