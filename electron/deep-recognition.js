const { hasConflictingSearchFormat, productIdentityQuery, rankSearchResults, searchQuery, MAX_QUERY, validateSearchTerm } = require('./web-search')

const MAX_SEARCHES = 3
const MAX_SOURCES = 5
const publicFormats = new Map([
  ['PNG 图片', ['PNG', 'www.w3.org', 'https://www.w3.org/TR/png-3/', '无损保存和传输栅格图像。']],
  ['SQLite 数据库', ['SQLite database file format', 'www.sqlite.org', 'https://www.sqlite.org/fileformat.html', '在单个文件里存储可查询的 SQLite 数据库。']],
  ['QCOW2 虚拟机磁盘', ['QCOW2 virtual disk', 'www.qemu.org', 'https://www.qemu.org/docs/master/interop/qcow2.html', '保存虚拟机的磁盘数据，可按需分配空间并支持快照。']],
  ['Zstandard 压缩数据', ['Zstandard compression', 'www.rfc-editor.org', 'https://www.rfc-editor.org/rfc/rfc8878.html', '无损压缩数据，减少存储或传输所需空间。']],
  ['WebP 图片', ['WebP RIFF container', 'developers.google.com', 'https://developers.google.com/speed/webp/docs/riff_container', '保存静态或动画图片，支持有损和无损压缩。']],
  ['GZIP 压缩包', ['GZIP file format', 'www.rfc-editor.org', 'https://www.rfc-editor.org/rfc/rfc1952', '无损压缩数据流。它也可用于压缩 TAR 归档。']],
  ['Matroska 媒体容器', ['Matroska media container format', 'www.rfc-editor.org', 'https://www.rfc-editor.org/rfc/rfc9559', '把视频、音频和字幕等轨道放在同一个媒体容器里。']],
  ['Web 字体（WOFF）', ['WOFF File Format', 'www.w3.org', 'https://www.w3.org/TR/WOFF/', '以适合网页传输的压缩形式封装字体。']],
  ['JPEG 图片', ['JPEG 1 image format', 'jpeg.org', 'https://jpeg.org/jpeg/', '压缩并保存照片等连续色调图像。']],
  ['GIF 图片', ['GIF89a graphics interchange format', 'www.w3.org', 'https://www.w3.org/Graphics/GIF/spec-gif89a.txt', '保存索引色图像，也可存储多帧动画。']],
  ['WAV 音频', ['RIFF WAVE audio', 'learn.microsoft.com', 'https://learn.microsoft.com/en-us/windows/win32/xaudio2/resource-interchange-file-format--riff-', '在 RIFF 容器中保存音频数据和播放参数。']],
  ['PDF 文档', ['Adobe Portable Document Format', 'www.adobe.com', 'https://www.adobe.com/acrobat/about-adobe-pdf.html', '以固定版式交换和展示文档。']],
  ['ZIP 容器', ['PKWARE ZIP APPNOTE file format', 'pkware.cachefly.net', 'https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT', '将多个文件和目录条目打包，可压缩其中的数据。']],
  ['7z 压缩包', ['7z archive format', 'www.7-zip.org', 'https://www.7-zip.org/7z.html', '打包和压缩多个文件，可使用固实压缩。']],
  ['RAR 压缩包', ['RAR archive format technical note', 'www.rarlab.com', 'https://www.rarlab.com/technote.htm', '打包和压缩文件，格式支持分卷。']],
  ['Blender 三维工程', ['Blender blend project file', 'docs.blender.org', 'https://docs.blender.org/manual/en/latest/files/blend/open_save.html', '保存 Blender 工程数据，例如场景和模型。']],
  ['OpenType 字体', ['OpenType specification', 'learn.microsoft.com', 'https://learn.microsoft.com/en-us/typography/opentype/spec/', '存储字形和文本排版所需的字体数据。']],
  ['Windows 可执行程序（PE）', ['Windows PE file format', 'learn.microsoft.com', 'https://learn.microsoft.com/en-us/windows/win32/debug/pe-format', '封装 Windows 加载程序所需的代码、资源和元数据。']],
  ['Windows 本地程序组件（PE DLL）', ['Windows PE DLL file format', 'learn.microsoft.com', 'https://learn.microsoft.com/en-us/windows/win32/debug/pe-format', '供 Windows 程序加载和使用的动态链接库格式。']],
  ['Windows Installer 安装包（MSI）', ['Windows Installer MSI package', 'learn.microsoft.com', 'https://learn.microsoft.com/en-us/windows/win32/msi/windows-installer-portal', '供 Windows Installer 安装或维护软件时使用。']],
  ['Windows 快捷方式', ['Windows Shell Link binary file format', 'learn.microsoft.com', 'https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-shllink/', '保存指向文件、目录或其他目标的定位信息。']],
  ['GGUF 模型权重', ['GGUF file format specification', 'github.com', 'https://github.com/ggml-org/ggml/blob/master/docs/gguf.md', '保存兼容工具加载模型所需的张量数据和元数据。']]
])

function searchOptions(features, term, packageInfo) {
  if (term) return [validateSearchTerm(term)]
  if (hasConflictingSearchFormat(features)) return []
  if (packageInfo) {
    const { name, entry, subpath, publicProject } = packageInfo
    if (!publicProject || !subpath) return []
    if (packageInfo.searchHint) {
      return [
        '"' + subpath + '" "' + packageInfo.searchHint + '" site:' + publicProject.domain,
        '"' + entry + '" "' + subpath + '" site:' + publicProject.domain,
        '"' + subpath + '" site:' + publicProject.domain
      ]
    }
    const projectSite = publicProject.repository ? 'github.com/' + publicProject.repository : publicProject.domain
    return [...new Set([
      '"' + entry + '"' + (packageInfo.localOwner ? ' "' + name + '"' : '') + ' site:' + (publicProject.domain || projectSite),
      (packageInfo.localOwner ? '' : '"' + name + '" ') + '"' + subpath + '" site:' + projectSite,
      '"' + name + '" "' + subpath + '" documentation'
    ])]
  }
  const query = searchQuery(features, term)
  const format = features.formatKind && publicFormats.get(features.verifiedFormat)
  if (format && !features.productIdentity && features.recognitionTier !== 'corroborated-product') {
    return ['"' + format[0] + '" site:' + format[1]]
  }
  if (!query) return []
  const product = features.productIdentity
  const byName = productIdentityQuery(features, false)
  const byVersion = byName && product.version ? byName + ' ' + product.version : ''
  const individualClue = (features.publicNameClues || []).find(clue => typeof clue === 'string' && clue.length <= 100 && clue !== features.software && !/[\\/:\x00-\x1f]/.test(clue))
  const componentQuery = !byName && individualClue ? searchQuery({
    ...features, publicNameClues: [individualClue], publicContextClues: [], category: ''
  }) : ''
  return [...new Set([query, byName, byVersion, componentQuery].filter(value => value && value.length <= MAX_QUERY))]
}

function parseDecision(value) {
  if (typeof value !== 'string') return {}
  try {
    const decision = JSON.parse(value.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''))
    return decision && typeof decision === 'object' ? decision : {}
  } catch { return {} }
}

function matchesProduct(row, features) {
  const product = features.productIdentity
  const text = (row.title + ' ' + (row.snippet || '')).toLowerCase()
  return Boolean(product?.name && product?.publisher && text.includes(product.name.toLowerCase()) &&
    text.includes(product.publisher.toLowerCase()))
}

function packageSource(row, packageInfo) {
  if (!row || !packageInfo?.publicProject || !packageInfo.subpath) return false
  const { domain, repository } = packageInfo.publicProject
  let url
  try { url = new URL(row.url) } catch { return false }
  if (url.protocol !== 'https:' || url.username || url.password) return false
  if (/\/agents\.md$/i.test(url.pathname)) return false
  const repositoryPath = '/' + repository
  const githubPath = url.pathname.toLowerCase().replace(/\/$/, '')
  const official = domain && (url.hostname === domain || url.hostname.endsWith('.' + domain)) ||
    repository && url.hostname === 'github.com' && (githubPath === repositoryPath ||
      ['blob', 'tree', 'wiki'].some(section => githubPath.startsWith(repositoryPath + '/' + section + '/')))
  const text = (row.title + ' ' + (row.snippet || '')).toLowerCase().replace(/[^a-z0-9]/g, '')
  const subpath = packageInfo.subpath.toLowerCase().replace(/[^a-z0-9]/g, '')
  return Boolean(official && subpath && text.includes(subpath))
}

const compact = text => String(text || '').toLowerCase().replace(/[^a-z0-9]/g, '')

function excerptsFor(row, component) {
  const excerpts = []
  const term = compact(component?.subpath)
  const sections = (row.snippet || '').split(/(?=\s#{1,6}\s+)/u)
    .filter(section => !term || compact(section).includes(term))
  // Match the section with its code examples intact, then offer the surrounding prose only.
  const plainBlocks = sections.flatMap(section => section.split('```').filter((_text, index) => index % 2 === 0))
  for (const block of plainBlocks) {
    const sentences = block.split(/(?<=[。！？])|(?<=[.!?])\s+|\s+#{1,6}\s+/u)
      .map(text => text.trim()).filter(text => text.length >= 16 && text.length <= 240 &&
        !/^(?:it has the same signature|它的签名|skip to content|该函数接受|该函数接收|(?:the|this) function (?:takes|accepts|receives))/i.test(text) &&
        !/(?:is integrated into|is available for|operating systems and products|已集成到|not recommended|不建议|异步版本|asynchronous version)/i.test(text) &&
        !/(?:\bis instantiated in\b|\ball apis in the next section\b|\bonly exporting the minimal needed\b|仅说明.*导入)/i.test(text) &&
        !/\b(?:and|or|for|with|from|to)$/i.test(text) &&
        !/[{}]|\b(?:assert|deepEqual)\s*\(|\.{3}|\[\.\.\.\]/.test(text))
    for (const [index, sentence] of sentences.entries()) {
      const next = sentences[index + 1]
      const pair = next && sentence + ' ' + next
      if (pair && pair.length <= 240 && row.snippet.includes(pair)) excerpts.push(pair)
      excerpts.push(sentence)
    }
  }
  return [...new Set(excerpts)].slice(0, 14)
}

const documentedUses = {
  'signed-node-msi': ['nodejs.org', 'https://nodejs.org/en/download', '在 Windows 上安装 Node.js，用于运行 JavaScript 程序。'],
  'signed-powershell-msi': ['learn.microsoft.com', 'https://learn.microsoft.com/en-us/powershell/scripting/install/installing-powershell-on-windows', '在 Windows 上安装 PowerShell 命令行和脚本运行环境。'],
  'signed-python-installer': ['www.python.org', 'https://www.python.org/downloads/windows/', '在 Windows 上安装 Python 解释器和所选配套工具。'],
  'signed-vscode-installer': ['code.visualstudio.com', 'https://code.visualstudio.com/docs/setup/windows', '在 Windows 上安装 Visual Studio Code 代码编辑器。'],
  'notepad.exe': ['learn.microsoft.com', 'https://learn.microsoft.com/en-us/windows-insider/release-notes/apps/notepad', '打开 Windows 记事本，用于查看和编辑文本。'],
  'calc.exe': ['support.microsoft.com', 'https://support.microsoft.com/en-us/windows/apps/use-the-calculator-in-windows', '打开 Windows 计算器，进行计算和单位换算。'],
  'charmap.exe': ['support.microsoft.com', 'https://support.microsoft.com/en-us/word/insert-ascii-or-unicode-latin-based-symbols-and-characters', '打开字符映射表，查找和复制字体中的特殊字符。'],
  'magnify.exe': ['support.microsoft.com', 'https://support.microsoft.com/en-us/accessibility/windows/magnifier/use-magnifier-to-make-things-on-the-screen-easier-to-see', '打开放大镜，放大屏幕上的内容。'],
  'osk.exe': ['support.microsoft.com', 'https://support.microsoft.com/en-us/accessibility/windows/use-the-on-screen-keyboard-osk-to-type', '打开屏幕键盘，通过屏幕上的按键输入文字。'],
  'taskmgr.exe': ['learn.microsoft.com', 'https://learn.microsoft.com/en-us/troubleshoot/windows-server/support-tools/support-tools-task-manager', '打开任务管理器，查看运行中的进程及其资源用量。'],
  'rollup/parseAst': ['rollup/rollup', 'https://rollupjs.org/javascript-api/#accessing-the-parser', '在 Rollup 构建之外解析 JavaScript 代码并返回语法树。'],
  'rollup/getLogFilter': ['rollup/rollup', 'https://rollupjs.org/javascript-api/#applying-advanced-log-filters', '按 Rollup 命令行语法生成日志过滤器。'],
  'xmllite.dll': ['learn.microsoft.com', 'https://learn.microsoft.com/en-us/archive/msdn-magazine/2007/april/xmllite-a-small-and-fast-xml-parser-for-native-c', '为 Windows 程序提供 XML 文档的读取和写入功能。'],
  'wimgapi.dll': ['learn.microsoft.com', 'https://learn.microsoft.com/en-us/windows-hardware/manufacture/desktop/wim/dd851913(v=msdn.10)?view=windows-11', '提供 Windows 映像操作，可把目录捕获为 WIM 映像。'],
  'Compress-Archive': ['learn.microsoft.com', 'https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.archive/', 'PowerShell 的 ZIP 模块，提供创建和解压 ZIP 文件的命令。']
}

function assessCitation(decision, { sources, features, term, packageInfo, hasConflict, verifiedOwner }) {
  const cited = typeof decision.source === 'string' ? sources.get(decision.source) : undefined
  if (!cited || hasConflict) return {}
  const product = features.productIdentity
  const matchedProduct = matchesProduct(cited, features)
  const matchedExport = packageSource(cited, packageInfo)
  const fileClue = cited.matches.identity.some(clue => clue !== product?.name?.toLowerCase() &&
    clue !== term?.toLowerCase() && (features.publicNameClues || []).some(name => name.toLowerCase() === clue))
  const index = typeof decision.excerpt === 'string' && /^\d{1,2}$/.test(decision.excerpt)
    ? Number(decision.excerpt) : decision.excerpt
  const excerpts = excerptsFor(cited, packageInfo)
  const excerpt = Number.isInteger(index) ? excerpts[index] : typeof decision.quote === 'string' ? decision.quote.trim() : ''
  const supportedExcerpt = (matchedExport ||
    (matchedProduct || verifiedOwner && cited.matches.software.length) && (fileClue || cited.matches.format.length)) &&
    excerpt?.length >= 16 && excerpt.length <= 240 && cited.snippet?.includes(excerpt) &&
    (!matchedExport || excerpts.includes(excerpt)) ? excerpt : ''
  return { cited, matchedProduct, supportedExcerpt }
}

async function investigateFile({ features, term, packageInfo, release, lookup, decide, assertCurrent, isTimedOut = () => false }) {
  const hasConflict = features.recognitionTier === 'conflicting-evidence' || features.identityConflict ||
    hasConflictingSearchFormat(features) || Boolean(packageInfo && features.formatKind && features.formatKind !== (packageInfo.expectedFormat || 'development-source'))
  const verifiedPurpose = !packageInfo && features.recognitionTier === 'verified-context' && features.recognitionConfidence >= 0.95 &&
    !hasConflict
  const verifiedOwner = !hasConflict && features.recognitionTier === 'corroborated-product' &&
    !['未确定', '未知', ''].includes(features.software || '')
  const documented = !term && !hasConflict && Object.hasOwn(documentedUses, packageInfo?.entry) ? documentedUses[packageInfo.entry] : null
  const reference = documented && documented[0] === (packageInfo.publicProject?.repository || packageInfo.publicProject?.domain)
    ? { title: packageInfo.entry, url: documented[1], domain: new URL(documented[1]).hostname, relevant: true, purpose: documented[2] } : null
  const formatSpec = !packageInfo && features.formatKind && publicFormats.get(features.verifiedFormat)
  const available = lookup && !reference && (term || !verifiedPurpose && !hasConflict) ? searchOptions(features, term, packageInfo).map((query, id) => ({ id, query })) : []
  const sources = new Map()
  const searches = []
  let stop = verifiedPurpose && !term ? 'local-confirmed' : available.length ? 'settled' : lookup ? 'no-search-clues' : 'search-unavailable'
  let citation = {}
  try {
    while (available.length || sources.size) {
      assertCurrent()
      const decision = (term || formatSpec && available.length === 1) && !searches.length ? { search: available[0].id } : parseDecision(await decide({
        features: packageInfo?.publicProject
          ? { objectType: features.objectType, verifiedFormat: features.verifiedFormat, package: packageInfo.name, export: packageInfo.entry }
          : features,
        searches, queries: searches.length < MAX_SEARCHES ? available : [],
        sources: [...sources.values()].sort((a, b) => b.relevanceScore - a.relevanceScore).slice(0, MAX_SOURCES).map(row => ({ title: row.title, snippet: row.snippet, url: row.url, excerpts: excerptsFor(row, packageInfo) }))
      }))
      assertCurrent()
      let next = available.findIndex(option => option.id === decision.search)
      if (decision.source) {
        const evaluated = assessCitation(decision, { sources, features, term, packageInfo, hasConflict, verifiedOwner })
        if (evaluated.supportedExcerpt || evaluated.matchedProduct) citation = evaluated
        // A partial identity match does not settle the file's specific purpose.
        if (evaluated.supportedExcerpt) break
        next = available.length ? 0 : -1
        if (next === -1) stop = 'insufficient-source-evidence'
      }
      if (next === -1 || searches.length >= MAX_SEARCHES) {
        if (searches.length >= MAX_SEARCHES) stop = 'search-limit'
        break
      }
      const [{ query }] = available.splice(next, 1)
      const results = await lookup(query)
      assertCurrent()
      const formatUrl = formatSpec && new URL(formatSpec[2])
      const ranked = rankSearchResults(results, features, term)
        .filter(row => packageInfo?.publicProject ? packageSource(row, packageInfo) && excerptsFor(row, packageInfo).length :
          (formatUrl && normalizedFormatUrl(row.url) === normalizedFormatUrl(formatUrl.href)) ||
          ['identity-match', 'format-match', 'product-match'].includes(row.relevance))
      searches.push({ query, relevant: ranked.length })
      for (const row of ranked) {
        const previous = sources.get(row.url)
        if (!previous || excerptsFor(row, packageInfo).length > excerptsFor(previous, packageInfo).length) sources.set(row.url, row)
      }
      if (!available.length && !sources.size) { stop = 'no-matching-sources'; break }
    }
  } catch (error) {
    if (!isTimedOut()) throw error
    stop = 'time-limit'
  }

  const product = features.productIdentity
  const { cited, matchedProduct, supportedExcerpt } = citation
  const verifiedAlias = verifiedPurpose && features.verifiedFormat === 'Windows 应用执行别名'
  const format = (!hasConflict && packageInfo?.localFormat) || (features.formatKind || features.objectType === '文件夹' ? features.verifiedFormat
    : packageInfo && !hasConflict ? '脚本入口（包清单与扩展名）' : '未核实')
  const owner = !hasConflict && release ? '与 npm 官方发布包一致：' + release.title
    : !hasConflict && packageInfo ? packageInfo.localOwner || '包清单将此文件列为 ' + packageInfo.entry + ' 的入口'
    : verifiedAlias ? '本机应用注册记录指向 ' + features.software
    : verifiedOwner ? '本地配套记录指向 ' + features.software
    : matchedProduct ? '公开资料匹配程序自报的产品和发布者，实际归属仍需核对'
      : product?.name ? '程序自报 ' + product.name + '，归属未确认' : '未确认'
  const purpose = reference ? reference.purpose
    : !hasConflict && release ? 'npm 软件发布包，用于分发和安装该软件包'
    : verifiedPurpose ? features.localDescription
    : supportedExcerpt ? '网页描述与文件线索匹配：' + supportedExcerpt : '未确认'
  const sourceLinks = reference ? [reference] : !hasConflict && release ? [release] : matchedProduct || supportedExcerpt
    ? [{ title: cited.title, url: cited.url, domain: cited.domain, relevant: true }] : []
  if (formatSpec && !sourceLinks.some(source => source.url === formatSpec[2])) {
    sourceLinks.push({ title: formatSpec[0], domain: formatSpec[1], url: formatSpec[2], relevant: true })
  }
  return {
    format, owner, purpose, conflict: hasConflict,
    ...(formatSpec ? { formatPurpose: formatSpec[3] } : {}),
    stop: reference || (!hasConflict && release) ? 'reference-confirmed' : stop,
    searchCount: searches.length, ...(term && searches.length ? { query: searches[0].query } : {}),
    sources: sourceLinks
  }
}

function normalizedFormatUrl(value) {
  const canonical = value.split(/[?#]/)[0].replace(/\/$/, '')
  return canonical.replace(/^(https:\/\/www\.rfc-editor\.org\/rfc\/rfc\d+)\.(?:html|txt)$/i, '$1')
}

module.exports = { investigateFile }
