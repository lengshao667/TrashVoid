const fs = require('node:fs/promises')
const path = require('node:path')
const { explainFile } = require('./file-explainer')
const { readFileSignature } = require('./file-signature')
const { readFolderOverview } = require('./folder-overview')
const { collectRecognitionEvidence, resolveRecognition, layeredDescription } = require('./recognition-evidence')
const { annotateExplanation } = require('./recognition-policy')
const { contextFor } = require('./file-context')
const { collectProductContext, collectAssociatedExtraction } = require('./product-context')
const { recycleIdentity } = require('./recycle-metadata')
const { productName } = require('./program-version')
const { describeSoftwarePurpose } = require('./software-purpose')
const { sameMetadata } = require('./identity-metadata')
const { inspectStoragePath } = require('./file-storage-state')
const { createRecognitionTrace } = require('./recognition-trace')
const { inspectPlainPath } = require('./file-operation-guard')
const PRIVATE_ROLES = new Set(['security-data', 'account-data', 'chat-data', 'cloud-data', 'remote-data', 'medical-data', 'personal-data', 'mail-data'])

// Conclusion sources that are never backed by file content.
const UNVERIFIED_SOURCES = new Set(['local-rule', 'context-rule', 'narrow-folder-rule'])

function applyProductIdentity(explanation, signature, product) {
  const embedded = signature?.programIdentity
  const embeddedName = productName(embedded?.productName)
  const contextName = productName(product?.name)
  const isProgram = signature?.formatKind === 'executable'
  const formatConflict = signature?.status === 'verified' && ['game-program', 'app-program'].includes(product?.role) && !isProgram
  const conflict = formatConflict || product?.conflict || (isProgram && embeddedName && contextName && embeddedName.toLowerCase() !== contextName.toLowerCase())
  const sameProduct = embeddedName && contextName && embeddedName.toLowerCase() === contextName.toLowerCase()
  const isSharedComponent = Boolean(contextName && embedded && !sameProduct)
  const publisher = product?.publisher || (isSharedComponent ? '' : embedded?.publisher) || ''
  const identity = { name: contextName || embeddedName, publisher,
    version: isSharedComponent ? '' : embedded?.version || embedded?.fileVersion || '',
    componentProducer: isSharedComponent ? embedded.publisher || '' : '',
    componentVersion: isSharedComponent ? embedded.version || embedded.fileVersion || '' : '',
    source: product?.source || (embedded ? '程序自带产品信息' : ''),
    nameStatus: conflict ? 'conflicting' : contextName ? 'corroborated' : embeddedName ? 'self-reported' : 'unknown',
    publisherStatus: publisher ? 'self-reported' : 'unknown',
    publicIdentity: product?.publicIdentity !== false,
    engine: product?.engine || embedded?.engine || '', role: product?.role || '' }
  if (!embedded && !product) return explanation
  if (conflict) return { ...explanation, productIdentity: { ...identity, name: '' },
    what: formatConflict ? `文件头显示这是${signature.formatLabel}，与配套目录中的启动程序角色不一致，不能仅凭目录把它认作程序。`
      : '程序自带的名称与配套文件中的产品名称不一致，可能是共享启动组件，也可能混入了其他文件；所属软件还需要核对。',
    evidence: [...(explanation.evidence || []), '产品身份线索存在冲突，不据此确定归属'], identityConflict: true }
  const owner = contextName || (isProgram ? embeddedName : '') || explanation.owner || ''
  let what = explanation.what, result = explanation.result, kind = explanation.kind
  if (product && ['game-program', 'app-program'].includes(product.role)) {
    kind = 'executable'
    what = contextName ? `这是${contextName}的启动程序，用来打开${product.role === 'game-program' ? '游戏' : '应用'}。`
      : `这是用${product.engine}制作的应用启动程序，具体产品名称还未确认。`
    result = '删除后可能无法启动，请通过所属应用的卸载或管理功能处理。'
  } else if (product && typeIsDirectoryRole(product.role)) {
    what = contextName ? `这是${contextName}的${product.role === 'game-directory' ? '游戏' : '应用'}目录，存放启动程序和运行需要的文件。`
      : `这是用${product.engine}制作的应用目录，具体产品名称还未确认。`
    result = '不要直接整夹删除；不再使用时先通过应用卸载或确认其中没有个人数据。'
  } else if (product && /-config$/.test(product.role)) {
    kind = 'software-config'
    what = `这是${contextName || '所属应用'}的设置文件，程序会从这里读取名称或运行设置。`
  } else if (product && /-resource$/.test(product.role) && !['game-save', 'database', 'design-project', 'software-config', 'software-plugin'].includes(kind)) {
    if (['unknown', 'program-resource', 'development-source', 'media-file', 'font-file', 'archive'].includes(kind)) {
      kind = 'program-resource'
      what = `这是${contextName || '所属应用'}运行时使用的${signature?.formatKind === 'program-resource' ? '程序组件' : '资源文件'}，不能当作独立下载文件处理。`
      result = '删除可能造成应用缺少内容或无法运行，请通过所属应用管理。'
    } else if (contextName && !explanation.owner) what = `${contextName}目录中的文件。${what}`
  } else if (embeddedName && isProgram && !['installer', 'update-package'].includes(kind)) {
    const purpose = describeSoftwarePurpose({ name: embeddedName, publisher: embedded?.publisher })
    what = purpose.purposeConfidence >= 0.9 ? purpose.purposeSummary
      : `这个程序自带的产品名称是${embeddedName}，具体功能还需要结合来源确认。`
    if (kind === 'unknown') kind = 'executable'
  } else if (embeddedName && signature?.formatKind === 'program-resource') {
    const productName = String(embeddedName).replace(/\s*\d{4}\/\d{1,2}\/\d{1,2}.*$/, '').trim()
    what = `${explanation.owner ? `${explanation.owner}` : '某个软件'}用到的程序组件${productName ? `（${productName}）` : ''}，不能单独当成下载文件或垃圾删掉。`
  } else if (embeddedName && ['installer', 'update-package'].includes(kind)) {
    what = `这是标为${embeddedName}的安装或更新程序，用于安装、修复或更新软件。`
  }
  // Keep protection independent from richer identity. Neither a product name nor publisher
  // proves the actual functionality, authenticity, safety, or permission to delete.
  return { ...explanation, owner, kind, what, result, productIdentity: identity,
    source: product ? 'product-context' : 'program-metadata',
    confidence: Math.max(explanation.confidence || 0, product ? 0.94 : 0.88),
    evidence: [...(explanation.evidence || []), identity.source,
      '名称和厂家来自本地产品字段，不等于数字签名验证或安全性证明'] }
}
function typeIsDirectoryRole(role) { return role === 'game-directory' || role === 'app-directory' }

async function inspectRecognition(target, { expectedStat, type, includeFolderBytes = false, includeFolderOverview = true } = {}) {
  const trace = createRecognitionTrace()
  let stat
  try { stat = expectedStat || await fs.lstat(target) }
  catch (error) { trace.mark('storage-boundary', 'failed', { reason: 'metadata-unreadable' }); throw trace.fail(error) }
  const objectType = type || (stat.isDirectory() ? 'folder' : stat.isFile() ? 'file' : 'unknown')
  const alias = objectType !== 'folder' && await require('./windows-app-alias').windowsAppAlias(target)
  if (alias) {
    if (!sameMetadata(stat, await fs.lstat(target))) throw trace.fail(new Error('文件在检查期间发生变化，请重新查看。'))
    const signature = { status: 'verified', formatKind: 'shortcut', formatLabel: 'Windows 应用执行别名', evidence: [] }
    const explanation = annotateExplanation({ kind: 'shortcut', owner: alias.name, preserve: true, confidence: 0.98,
      source: 'verified-context', what: '这是' + alias.name + '的启动入口，用于' + alias.purpose + '。',
      result: '这是系统管理的应用入口，请在 Windows 设置中管理执行别名。' }, { type: 'file', signature })
    trace.mark('local-purpose', 'matched', { reason: 'registered-app-execution-alias' })
    return { target, stat, type: 'file', signature, explanation, folderOverview: null, recognitionEvidence: null,
      recognitionTrace: trace.finish('completed', explanation) }
  }
  let explanation = explainFile({ path: target, name: path.basename(target), type: objectType })
  trace.mark('local-purpose', explanation.kind === 'unknown' ? 'unknown' : 'matched', { role: explanation.kind, source: explanation.source })
  const storage = await inspectStoragePath(target)
  trace.mark('storage-boundary', storage.allowed ? 'passed' : 'skipped', { reason: storage.allowed ? 'local-readable' : 'storage-restricted' })
  if (!storage.allowed) {
    const signature = { status: storage.context ? 'skipped' : 'unreadable', readBytes: 0, formatKind: null, formatLabel: '尚未核实', evidence: [] }
    explanation = annotateExplanation({ ...explanation, ...(storage.context || {}), preserve: true,
      result: storage.message, ...(!storage.context ? { what: '暂时无法读取这个位置，不能确认文件用途。', confidence: 0, source: 'unreadable' } : {}) }, { type: objectType, signature })
    trace.mark('recognition-policy', 'applied', { reason: 'storage-restricted' })
    return { target, stat, type: objectType, explanation, signature, folderOverview: null, recognitionEvidence: null,
      recognitionTrace: trace.finish('blocked', explanation) }
  }
  try {
    const checked = await inspectPlainPath(target)
    if (!sameMetadata(stat, checked.stat)) throw Object.assign(new Error('文件在检查期间发生变化，请重新查看。'), { code: 'ESTALE' })
    const expanded = checked.target !== target
    target = checked.target
    explanation = explainFile({ path: target, name: path.basename(target), type: objectType })
    trace.mark('local-purpose', explanation.kind === 'unknown' ? 'unknown' : 'matched', { role: explanation.kind, source: explanation.source })
    trace.mark('path-normalization', 'passed', { adopted: expanded, reason: 'checked-canonical-path' })
  } catch (error) { trace.mark('path-normalization', 'failed', { reason: error.code === 'ESTALE' ? 'file-changed' : 'path-changed-or-restricted' }); throw trace.fail(error) }
  const recycle = await recycleIdentity(target, stat)
  trace.mark('recycle-pair', recycle ? 'matched' : 'no-match')
  const originalExplanation = recycle ? explainFile({ path: recycle.originalPath, name: recycle.originalName, type: objectType }) : null
  const signature = objectType === 'file'
    ? await readFileSignature(target, { role: recycle ? originalExplanation.kind : explanation.kind, expectedStat: stat })
    : { status: 'skipped', formatKind: null, formatLabel: '尚未核实', evidence: [] }
  trace.mark('file-signature', signature.status === 'verified' ? 'matched' : signature.status === 'unknown' ? 'unknown' : signature.status === 'skipped' ? 'skipped' : 'failed',
    { format: signature.formatKind, readBytes: signature.readBytes || 0, limited: objectType === 'file',
      reason: objectType !== 'file' ? 'not-a-file' : signature.status === 'skipped' ? 'reader-safety-rule' : signature.status === 'changed' ? 'file-changed' : 'bounded-file-header' })
  if (signature.status === 'changed') throw trace.fail(new Error('文件在检查期间发生变化，请重新查看。'))
  const folderOverview = objectType === 'folder' && includeFolderOverview
    ? await readFolderOverview(target, {
      role: explanation.kind, expectedStat: stat, includeBytes: includeFolderBytes,
      ...(includeFolderBytes ? { maxEntries: 100, maxDurationMs: 300 } : {})
    })
    : null
  trace.mark('folder-overview', !folderOverview || folderOverview.status === 'skipped' ? 'skipped' : folderOverview.status === 'partial' ? 'limited' : folderOverview.status === 'complete' ? 'passed' : 'failed',
    { reason: objectType !== 'folder' ? 'not-a-folder' : !includeFolderOverview ? 'overview-disabled' : 'bounded-current-directory', count: folderOverview?.examined || 0, limited: folderOverview?.partial === true })
  const recognitionEvidence = await collectRecognitionEvidence(target, explanation, objectType, trace)
  const beforeContext = explanation
  explanation = resolveRecognition(explanation, signature, recognitionEvidence)
  trace.mark('context-resolution', explanation.formatConflict ? 'conflict' : recognitionEvidence ? 'applied' : 'no-match',
    { role: recognitionEvidence?.kind, adopted: explanation !== beforeContext, reason: recognitionEvidence && explanation === beforeContext ? 'format-or-role-priority' : 'evidence-priority' })
  const description = layeredDescription(explanation, signature)
  trace.mark('format-description', explanation.formatConflict ? 'conflict' : 'applied',
    { role: description.roleKind, reason: description.roleKind !== explanation.kind ? 'verified-format-reclassification' : 'retained-role' })
  // Re-typing only sharpens the statement. It deliberately does NOT set `preserve`: the
  // recognition layer must never change deletion permission, which belongs to file-action-policy.
  explanation = { ...explanation, kind: description.roleKind, what: description.what, result: description.impact }
  if (recycle) {
    trace.mark('product-context', 'skipped', { reason: 'recycle-identity-priority' })
    trace.mark('product-identity', 'skipped', { reason: 'recycle-identity-priority' })
    const format = signature.status === 'verified' ? signature.formatLabel : objectType === 'folder' ? '文件夹' : '文件'
    explanation = { ...explanation, kind: originalExplanation.kind, owner: originalExplanation.owner,
      what: `这是已经删除、暂存在回收站中的${format}，原名是${recycle.originalName}。回收站记录只能找回原名和原位置，不能证明里面的具体内容。`,
      aiDescription: `这是已经删除、暂存在回收站中的${format}，不是 Windows 运行组件；已从配对记录找回原名，但没有验证完整内容。`,
      result: '需要时通过回收站恢复；不再需要时通过回收站清空，不要手动删除配套记录。',
      source: 'recycle-metadata', confidence: 0.98, preserve: true,
      evidence: ['同目录配对的回收站原名记录与当前文件大小一致'], recycleIdentity: recycle }
  } else if (!PRIVATE_ROLES.has(explanation.kind) && explanation.kind !== 'system-data' && !stat.isSymbolicLink()) {
    let product
    try { product = await collectProductContext(target, objectType, signature); trace.mark('product-context', product ? 'matched' : 'no-match') }
    catch { product = null; trace.mark('product-context', 'failed', { reason: 'probe-failed' }) }
    // Existing exact detectors remain authoritative; generic product fields enrich other cases.
    if (explanation.source !== 'verified-context' || !explanation.owner) {
      explanation = applyProductIdentity(explanation, signature, product)
      trace.mark('product-identity', explanation.identityConflict ? 'conflict' : explanation.productIdentity ? 'applied' : 'no-match')
    } else trace.mark('product-identity', 'skipped', { reason: 'verified-context-priority' })
  } else {
    trace.mark('product-context', 'skipped', { reason: 'protected-role' })
    trace.mark('product-identity', 'skipped', { reason: 'protected-role' })
  }
  if (signature.formatKind === 'archive' && !PRIVATE_ROLES.has(explanation.kind) && explanation.kind !== 'system-data' &&
      (!recycle || !PRIVATE_ROLES.has(originalExplanation.kind))) {
    let associated
    try { associated = await collectAssociatedExtraction(recycle?.originalPath || target); trace.mark('associated-extraction', associated ? 'matched' : 'no-match') }
    catch { associated = null; trace.mark('associated-extraction', 'failed', { reason: 'probe-failed' }) }
    if (associated) {
      const clue = `同名解压目录中的产品名称是${associated.name}，所以它可能是这个应用的压缩包；没有直接核实包内内容，也不能证明两个版本完全一致。`
      explanation = { ...explanation, owner: associated.name, source: 'associated-extraction',
        confidence: Math.min(explanation.confidence || 0.75, 0.75),
        what: recycle ? explanation.what + clue : `这可能是${associated.name}的压缩包，依据是旁边同名解压目录中的产品配置。没有直接核实包内内容，也不能证明两个版本完全一致。`,
        aiDescription: recycle ? explanation.aiDescription + clue : undefined,
        productIdentity: { name: associated.name, publisher: associated.publisher, version: '',
          source: associated.source, nameStatus: 'inferred', publisherStatus: 'unknown',
          publicIdentity: associated.publicIdentity, engine: associated.engine, role: 'archive' },
        evidence: [...(explanation.evidence || []), '同名解压目录仅为关联线索，不是压缩包内容验证'] }
    }
  } else trace.mark('associated-extraction', 'skipped', { reason: 'not-an-eligible-archive' })
  if (folderOverview?.types.length && explanation.kind === 'unknown' && !explanation.localTranslation && !explanation.productIdentity && !recycle) {
    explanation.what = `这个文件夹当前层主要包含${folderOverview.types.slice(0, 3).map(item => item.label).join('、')}，具体用途和所属软件还需要结合来源确认。`
    trace.mark('folder-purpose', 'applied')
  } else trace.mark('folder-purpose', 'skipped', { reason: 'existing-role-or-no-overview' })
  // P0-2: the tier was first computed before signature/context existed, so
  // verified-format tiers could never be reached. Recompute it now that both are known.
  const localContext = contextFor(target, objectType)
  explanation = annotateExplanation(explanation, {
    type: objectType, signature,
    contextRole: recognitionEvidence || (localContext.role?.pattern ? localContext.role : null)
  })
  // P0-5: a conclusion that was never checked against file content must not be presented
  // as high confidence. Only recognitionConfidence is capped; explanation.confidence is
  // left untouched because it participates in deletion-permission decisions.
  if (signature.status !== 'verified' && UNVERIFIED_SOURCES.has(explanation.source)) {
    explanation = {
      ...explanation,
      recognitionConfidence: Math.min(explanation.recognitionConfidence ?? 0, 0.89),
      evidence: [...new Set([...(explanation.evidence || []), signature.readBytes > 0
        ? '已做有限文件头检查，但未确认格式；用途结论仍来自名称或所在位置'
        : '未检查文件内容，结论来自名称或所在位置'])]
    }
  }
  trace.mark('recognition-policy', explanation.recognitionTier === 'conflicting-evidence' ? 'conflict' : 'applied')
  try {
    if (!sameMetadata(stat, await fs.lstat(target))) throw new Error('文件在检查期间发生变化，请重新查看。')
  } catch (error) { trace.mark('metadata-recheck', 'failed', { reason: 'metadata-changed-or-unreadable' }); throw trace.fail(error) }
  trace.mark('metadata-recheck', 'passed')
  return { target, stat, type: objectType, explanation, signature, folderOverview, recognitionEvidence,
    recognitionTrace: trace.finish('completed', explanation) }
}

// Only displayed rows receive deeper recognition. The full-disk walker stays metadata-only.
async function enrichRecognitionRows(rows, { signal, maxItems = 50, maxDurationMs = 1500, onTrace } = {}) {
  const started = Date.now(), output = []
  const notify = (index, diagnostic) => { try { if (typeof onTrace === 'function') onTrace(index, diagnostic) } catch {} }
  function skipped(index, reason, status = 'not-inspected') {
    if (typeof onTrace !== 'function') return
    const trace = createRecognitionTrace('batch'); trace.mark('row-inspection', status === 'failed' ? 'failed' : 'skipped', { reason }); notify(index, trace.finish(status))
  }
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]
    if (!row?.path || row.kind === 'software' || row.itemType === 'app' || index >= maxItems || signal?.aborted || Date.now() - started > maxDurationMs) {
      skipped(index, !row?.path ? 'missing-path' : row.kind === 'software' || row.itemType === 'app' ? 'application-row' : signal?.aborted ? 'cancelled' : index >= maxItems ? 'item-limit' : 'time-limit')
      output.push(row); continue
    }
    try {
      const stat = await fs.lstat(row.path)
      if (stat.isFile() && ((Number.isFinite(row.bytes) && row.bytes !== stat.size) ||
          (Number.isFinite(row.mtimeMs) && row.mtimeMs !== stat.mtimeMs))) { skipped(index, 'stale-row'); output.push(row); continue }
      const recognized = await inspectRecognition(row.path, { expectedStat: stat, includeFolderOverview: false })
      const { explanation, signature } = recognized
      notify(index, recognized.recognitionTrace)
      output.push({ ...row, path: recognized.target,
        name: path.basename(row.path).toLowerCase() !== path.basename(recognized.target).toLowerCase() ? path.basename(recognized.target) : row.name,
        what: explanation.what, summary: explanation.what, plainSummary: explanation.what,
        result: explanation.result, explanationKind: explanation.kind, roleKind: explanation.kind,
        explanationSource: explanation.source, explanationEvidence: explanation.evidence,
        explanationConfidence: explanation.recognitionConfidence, owner: explanation.owner,
        formatKind: signature.formatKind, formatLabel: signature.formatLabel, signatureStatus: signature.status,
        ...(explanation.preserve ? { preserve: true } : {}),
        productIdentity: explanation.productIdentity, identityConflict: explanation.identityConflict === true,
        formatConflict: explanation.formatConflict === true, recognitionTrace: recognized.recognitionTrace })
    } catch (error) { if (error.recognitionTrace) notify(index, error.recognitionTrace); else skipped(index, 'inspection-failed', 'failed'); output.push(row) }
  }
  return output
}

module.exports = { inspectRecognition, enrichRecognitionRows }
