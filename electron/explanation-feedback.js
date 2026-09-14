const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const DIMENSIONS = ['format', 'owner', 'purpose', 'impact']
const VERDICTS = new Set(['accurate', 'inaccurate', 'unsure'])

function csvCell(value) {
  const text = String(value ?? '')
  return '"' + (/^\s*[=+\-@]/.test(text) ? "'" : '') + text.replaceAll('"', '""') + '"'
}
function createFeedbackStore(directory) {
  const filename = path.join(directory, 'explanation-feedback.json')
  let queue = Promise.resolve()
  async function load() {
    try {
      const data = JSON.parse(await fs.readFile(filename, 'utf8'))
      if (data.version !== 1 || !Array.isArray(data.records) || data.records.some(record =>
        !record || typeof record.key !== 'string' || typeof record.path !== 'string' || !record.ratings || typeof record.ratings !== 'object' || Array.isArray(record.ratings) ||
        Object.entries(record.ratings).some(([key, value]) => !DIMENSIONS.includes(key) || !VERDICTS.has(value)))) throw new Error('invalid format')
      return data.records
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw new Error('本地反馈记录无法读取，原文件已保留。')
    }
  }
  function keyFor(snapshot) {
    return createHash('sha256').update(JSON.stringify([
      path.normalize(snapshot.path).toLowerCase(), snapshot.bytes, snapshot.mtimeMs, snapshot.ctimeMs,
      snapshot.explanationVersion, snapshot.formatLabel, snapshot.owner, snapshot.what, snapshot.impact
    ])).digest('hex')
  }
  function save(snapshot, dimension, verdict) {
    if (!snapshot?.path || !DIMENSIONS.includes(dimension) || !VERDICTS.has(verdict)) return Promise.reject(new Error('反馈内容无效'))
    const task = queue.then(async () => {
      const records = await load()
      const key = keyFor(snapshot)
      let record = records.find(item => item.key === key)
      if (!record) {
        record = { key, path: snapshot.path, name: snapshot.name, bytes: snapshot.bytes,
          mtimeMs: snapshot.mtimeMs, ctimeMs: snapshot.ctimeMs, explanationVersion: snapshot.explanationVersion, owner: snapshot.owner,
          formatLabel: snapshot.formatLabel, formatKind: snapshot.formatKind,
          roleKind: snapshot.roleKind, what: snapshot.what, impact: snapshot.impact,
          signatureStatus: snapshot.signatureStatus, ratings: {}, createdAt: new Date().toISOString() }
        records.push(record)
      }
      record.ratings[dimension] = verdict
      record.updatedAt = new Date().toISOString()
      await fs.mkdir(directory, { recursive: true })
      const temporary = path.join(directory, `explanation-feedback-${randomUUID()}.tmp`)
      try {
        await fs.writeFile(temporary, JSON.stringify({ version: 1, records }, null, 2), { flag: 'wx' })
        await fs.rename(temporary, filename)
      } finally { await fs.unlink(temporary).catch(() => {}) }
      return { saved: true, ratings: record.ratings }
    })
    queue = task.catch(() => {})
    return task
  }
  async function summary() {
    await queue
    const records = await load()
    return { records: records.length, dimensions: DIMENSIONS.map(dimension => {
      const count = verdict => records.filter(record => record.ratings[dimension] === verdict).length
      const accurate = count('accurate'), inaccurate = count('inaccurate'), unsure = count('unsure')
      return { dimension, accurate, inaccurate, unsure, unrated: records.length - accurate - inaccurate - unsure,
        rate: accurate + inaccurate ? +(accurate * 100 / (accurate + inaccurate)).toFixed(1) : null }
    }) }
  }
  async function csv() {
    await queue
    const records = await load()
    const titles = ['文件位置', '名称', '大小字节', '说明版本', '实际格式', '软件归属', '用途类别', '用途说明', '处理影响', '格式反馈', '软件归属反馈', '用途反馈', '影响反馈', '更新时间']
    const labels = { accurate: '准确', inaccurate: '不准确', unsure: '不确定' }
    const rows = records.map(record => [record.path, record.name, record.bytes, record.explanationVersion,
      record.formatLabel, record.owner, record.roleKind, record.what, record.impact,
      ...DIMENSIONS.map(key => labels[record.ratings[key]] || '未评价'), record.updatedAt])
    return '\uFEFF' + [titles, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')
  }
  return { save, summary, csv }
}
module.exports = { createFeedbackStore, csvCell }
