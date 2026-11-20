<script setup>
defineOptions({ name: 'DirectoryTree' })
defineProps({ nodes: { type: Array, default: () => [] }, entries: { type: Object, required: true }, selected: { type: String, default: '' }, busy: Boolean, level: { type: Number, default: 0 } })
defineEmits(['open', 'more'])
const folder = item => item.kind === 'folder' || (!item.kind && (item.hasChildren || item.children?.length))
</script>

<template>
  <ul class="directory-tree" :class="{ nested: level > 0 }">
    <li v-for="item in nodes.filter(folder)" :key="item.path">
      <button type="button" class="tree-item" :class="{ selected: selected === item.path }" :title="item.path" :disabled="busy" :aria-expanded="!!entries[item.path]?.expanded" @click="$emit('open', item)">
        <span class="tree-chevron" aria-hidden="true">{{ entries[item.path]?.expanded ? '⌄' : '›' }}</span><span class="tree-folder" aria-hidden="true">▱</span><span class="tree-name">{{ item.name }}</span>
      </button>
      <template v-if="entries[item.path]?.expanded">
        <DirectoryTree :nodes="entries[item.path].children" :entries="entries" :selected="selected" :busy="busy" :level="level + 1" @open="$emit('open', $event)" @more="$emit('more', $event)" />
        <button v-if="entries[item.path].children.length < entries[item.path].total" type="button" class="tree-more" :disabled="busy" @click="$emit('more', item)">显示更多</button>
      </template>
    </li>
  </ul>
</template>

<style scoped>
.directory-tree{list-style:none;margin:0;padding:0}.directory-tree.nested{padding-left:15px}.tree-item{display:flex;align-items:center;gap:7px;width:100%;min-width:0;padding:8px 9px;border:0;border-radius:5px;background:transparent;text-align:left;color:var(--text);font:inherit;font-size:12px;cursor:pointer}.tree-item:hover{background:#eef2fa}.tree-item.selected{background:var(--accent-soft);color:var(--accent);font-weight:600}.tree-chevron{width:10px;color:var(--muted);font-size:15px}.tree-folder{color:#7487a3;font-size:16px}.tree-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.tree-more{margin:4px 0 6px 26px;padding:2px;border:0;background:transparent;color:var(--accent);font:inherit;font-size:12px;cursor:pointer}.tree-item:focus-visible,.tree-more:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.tree-item:disabled,.tree-more:disabled{opacity:.55;cursor:default}
</style>
