const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')

function advicePreferenceKey(item) {
  const target = path.win32.normalize(String(item.path || '')).replace(/\\+$/, '').toLowerCase()
  const identity = item.itemType === 'app' ? 'app:' + (item.id || target + ':' + item.name) : 'file:' + target
  return createHash('sha256').update(identity).digest('hex')
}

function createAdvicePreferenceStore(directory) {
  const filename = path.join(directory, 'space-advice-kept.json')
  let queue = Promise.resolve()
  async function load() {
    try {
      const data = JSON.parse(await fs.readFile(filename, 'utf8'))
      if (data.version !== 1 || !Array.isArray(data.items) || data.items.length > 1000 || data.items.some(item =>
        !/^[a-f0-9]{64}$/.test(item?.key) || typeof item.name !== 'string' || typeof item.path !== 'string' ||
        !['file', 'app'].includes(item.itemType) || !path.win32.isAbsolute(item.path))) throw Error('invalid format')
      return data.items
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw Error('保留清单无法读取，原记录没有修改。请检查后再生成清理建议。')
    }
  }
  function update(change) {
    const task = queue.then(async () => {
      const items = change(await load())
      if (items.length > 1000) throw Error('保留清单已满，请先恢复一些项目的推荐。')
      await fs.mkdir(directory, { recursive: true })
      const temporary = path.join(directory, 'space-advice-kept-' + randomUUID() + '.tmp')
      try {
        await fs.writeFile(temporary, JSON.stringify({ version: 1, items }, null, 2), { flag: 'wx' })
        await fs.rename(temporary, filename)
      } finally { await fs.unlink(temporary).catch(() => {}) }
      return items
    })
    queue = task.catch(() => {})
    return task
  }
  function keep(item) {
    if (!item || !['file', 'app'].includes(item.itemType) || !path.win32.isAbsolute(item.path || '')) return Promise.reject(Error('保留项目无效。'))
    return update(items => [{ key: advicePreferenceKey(item), name: String(item.name || '未命名项目'), path: item.path,
      itemType: item.itemType, addedAt: new Date().toISOString() }, ...items.filter(row => row.key !== advicePreferenceKey(item))])
  }
  function restore(key) {
    if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) return Promise.reject(Error('保留记录无效。'))
    return update(items => items.filter(row => row.key !== key))
  }
  async function list() { await queue; return load() }
  return { list, keep, restore }
}

module.exports = { advicePreferenceKey, createAdvicePreferenceStore }
