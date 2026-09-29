const { parentPort, workerData } = require('node:worker_threads')
const path = require('node:path')
const { scanCapacity } = require('./capacity-scanner')
const { explainFile } = require('./file-explainer')
const controller = new AbortController()
let result
const key = value => path.resolve(value).toLowerCase()
function page(target, offset = 0, limit = 30) {
  if (!result) throw new Error('容量结果尚未就绪。')
  let rows = result.roots
  if (key(target) !== key(result.root)) {
    const relative = path.relative(result.root, path.resolve(target))
    if (path.isAbsolute(relative) || relative.split(path.sep).includes('..')) throw new Error('当前统计中没有找到这个目录。')
    for (const part of relative.split(path.sep)) {
      rows = rows?.find(row => row.name.toLowerCase() === part.toLowerCase())?.children
      if (!rows) break
    }
  }
  if (!rows) throw new Error('当前统计中没有找到这个目录，请重新统计。')
  offset = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0
  limit = Number.isSafeInteger(limit) ? Math.max(1, Math.min(100, limit)) : 30
  return { total: rows.length, offset, children: rows.slice(offset, offset + limit).map(({ children, ...row }) => ({
    ...row, children: [], hasChildren: Boolean(children.length),
    summary: row.summary || explainFile({ path: row.path, name: row.name, type: row.kind === 'file' ? 'file' : 'folder' }).what
  })) }
}
parentPort.on('message', message => {
  if (message.type === 'cancel') { controller.abort(); return }
  if (message.type !== 'page') return
  try { parentPort.postMessage({ type: 'page', id: message.id, result: page(message.target, message.offset, message.limit) }) }
  catch (error) { parentPort.postMessage({ type: 'page', id: message.id, error: error.message }) }
})
async function run() {
  result = await scanCapacity(workerData.root, { signal: controller.signal, describeRows: false,
    onProgress: progress => parentPort.postMessage({ type: 'progress', progress }) })
  const { roots, ...summary } = result
  parentPort.postMessage({ type: 'done', result: { ...summary, roots: page(result.root).children, rootCount: roots.length, treeCompacted: true } })
}
run().catch(error => { parentPort.postMessage({ type: 'error', error: error.message }); parentPort.close() })
