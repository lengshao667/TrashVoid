<script setup>
import { ref, computed } from 'vue'

const props = defineProps({
  groups: { type: Array, required: true },
  scanToken: { type: String, default: null }
})

const emit = defineEmits(['done', 'back'])

const selected = ref([])
const cautionOpen = ref(false)
const deleting = ref(false)
const errorMessage = ref('')
const riskFilter = ref('all')
const itemLimit = ref(40)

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

const selectedSizeGb = computed(() => selectedItems.value.reduce((sum, item) => sum + item.sizeGb, 0))

const visibleGroups = computed(() => {
  return props.groups
    .map((group) => {
      const filteredItems = riskFilter.value === 'all'
        ? group.items
        : group.items.filter((item) => (item.risk || group.key) === riskFilter.value)

      return {
        ...group,
        totalItems: filteredItems.length,
        items: filteredItems.slice(0, itemLimit.value)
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

async function submit() {
  errorMessage.value = ''

  if (!window.trashVoidAPI?.cleanup || !props.scanToken) {
    emit('done', {
      bytes: Math.round(selectedSizeGb.value * 1024 * 1024 * 1024),
      count: selectedItems.value.length
    })
    return
  }

  deleting.value = true
  try {
    const result = await window.trashVoidAPI.cleanup(props.scanToken, [...selected.value])
      emit('done', { bytes: result.bytes, count: result.count, failed: result.failed || 0 })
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
      <el-button text @click="$emit('back')">回到总览</el-button>
    </header>

    <section class="cleanup-body">
      <div class="cleanup-head">
        <div>
          <h1>清理清单</h1>
          <p class="muted">每一项都先告诉你这是什么、删了会怎样，再决定勾不勾。</p>
        </div>
        <el-select v-model="riskFilter" class="risk-filter" aria-label="按危险程度筛选" placeholder="筛选风险等级">
          <el-option v-for="option in riskOptions" :key="option.value" :label="option.label" :value="option.value" />
        </el-select>
      </div>

      <footer class="cleanup-bar">
        <div>
          <span class="bar-count">已选 {{ selected.length }} 项</span>
          <span class="bar-size">共 {{ selectedSizeGb.toFixed(2) }} GB</span>
        </div>
        <button
          type="button"
          class="cleanup-submit"
          :disabled="selected.length === 0 || deleting"
          @click.stop="submit"
        >
          {{ deleting ? '正在放回收站…' : '开始吞噬' }}
        </button>
      </footer>

      <div class="zone-list">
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
            <el-checkbox-group v-model="selected">
              <div v-for="item in group.items" :key="item.id" class="cleanup-item">
                <el-checkbox v-if="group.key !== 'forbidden'" :value="item.id" class="item-check" />
                <span v-else class="lock-icon"><el-icon><Lock /></el-icon></span>
                <div class="item-main">
                  <div class="item-title-row">
                    <span class="item-name">{{ item.name }}</span>
                    <span class="item-size">{{ item.sizeGb }} GB</span>
                    <button
                      type="button"
                      class="item-location"
                      @click.stop="openItemLocation(item)"
                    >
                      查找位置
                    </button>
                  </div>
                  <p class="item-what">这是什么：{{ item.what }}</p>
                  <p class="item-result">删了会怎样：{{ item.result }}</p>
                </div>
              </div>
            </el-checkbox-group>
            <button
              v-if="group.totalItems > group.items.length"
              type="button"
              class="load-more"
              @click="loadMore"
            >
              加载更多（剩余 {{ group.totalItems - group.items.length }} 项）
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

.risk-filter {
  width: 190px;
  flex-shrink: 0;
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
  background: rgba(12, 24, 48, 0.9);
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
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  line-height: 1.5;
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
  background: rgba(12, 24, 48, 0.9);
  color: var(--green-soft);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}

.item-location:hover {
  border-color: var(--green-soft);
}

.item-what,
.item-result {
  margin: 5px 0 0;
  font-size: 13px;
  line-height: 1.5;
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
  background: rgba(6, 13, 29, 0.94);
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

.cleanup-error {
  margin-top: 16px;
  color: var(--red);
}

.cleanup-submit {
  padding: 12px 22px;
  border: 0;
  border-radius: 10px;
  background: var(--green);
  color: #06131d;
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
  background: rgba(12, 24, 48, 0.9);
  color: var(--green-soft);
  cursor: pointer;
}

.empty-filter {
  margin-top: 24px;
  color: var(--muted);
  text-align: center;
}
</style>
