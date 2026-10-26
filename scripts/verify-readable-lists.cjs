const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createServer } = require('vite')
const { fileMenu, fileAction , aiRecognition } = require('./fixtures/file-menu.cjs')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/qsrgu/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')

async function run() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'trashvoid-readable-lists-'))
  const server = await createServer({ cacheDir: path.join(output,'vite-cache'), server: { host: '127.0.0.1', port: 0, watch: null } }); await server.listen()
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 900 } }); page.setDefaultTimeout(12000)
    page.setDefaultNavigationTimeout(45000)
    const errors = []; page.on('pageerror', error => { errors.push(error.message); console.error('Page error: '+error.message) })
    page.on('console', message => { if(message.type()==='error') console.error(message.text()) })
    await page.addInitScript(() => {
      localStorage.setItem('trashvoid-onboarding-v1', 'done')
      const GB = 1024 ** 3, drive = { letter: 'C:', usedGb: 190, totalGb: 256, usedBytes: 190 * GB, freeBytes: 66 * GB }
      const app = { id: 'office', name: 'Microsoft Office 家庭和学生版 2021 - zh-cn', bytes: 5.46 * GB, sizeScope: 'registry-estimate', version: '16.0.20326.20158', publisher: 'Microsoft Corporation（微软公司）', installed: '20260209', architectureLabel: '64 位', source: 'installed-registry', identityVerified: true, uninstallAvailable: true, location: 'C:\\Program Files\\Microsoft Office', purposeSummary: '用于编辑文档、处理表格和制作演示文稿，包含 Word、Excel 和 PowerPoint。' }
      const apps = [app, { ...app, id: 'steam', name: 'Steam', bytes: 10.26 * GB, version: '2.10.91.91', publisher: 'Valve Corporation', location: 'C:\\Program Files (x86)\\Steam', purposeSummary: '用于购买、下载、更新和启动游戏，也可以管理游戏库、存档和社区内容。' }, { ...app, id: 'nvidia', name: 'NVIDIA Graphics Driver / 图形驱动程序与设备组件', bytes: 2.13 * GB, version: '32.0.15.8180', publisher: 'NVIDIA Corporation', location: 'C:\\Program Files\\NVIDIA Corporation', purposeSummary: '为 NVIDIA 显卡提供显示输出、游戏加速和计算支持。' }]
      const file = { id: 'large', name: 'Android_API_36_Google_Play_x86_64_开发测试完整系统镜像_20260927.img', path: 'C:\\Users\\Tester\\AppData\\Local\\Android\\Sdk\\system-images\\android-36\\google_apis_playstore\\x86_64\\Android_API_36_Google_Play_x86_64_开发测试完整系统镜像_20260927.img', bytes: 12.64 * GB, plainSummary: '这是 Android 模拟器使用的系统镜像，包含运行测试设备需要的系统内容；建议通过开发工具管理，不要仅凭文件大小删除。' }
      const summary = '保存个人文档、下载资料和应用数据，其中可能包含正在使用的项目、配置与备份，请先确认用途。'
      const directory = { name: '用户资料与长期项目备份_2026_完整目录', path: 'C:\\Users\\Tester\\Documents\\长期项目与工作资料备份_2026', bytes: 101.8 * GB, files: 732545, unreadable: 7, summary, hasChildren: true }
      const copyPaths = ['C:\\Users\\Tester\\Documents\\项目资料与交付归档\\2026第三季度\\客户确认版本\\', 'C:\\Users\\Tester\\Downloads\\邮件附件与临时传输文件\\2026第三季度\\', 'C:\\Archive\\项目最终归档\\2026\\'].map(root => root + '产品演示视频_最终确认版本_含完整字幕与项目说明_20260927.mp4')
      const duplicate = { id: 'duplicates', name: '产品演示视频_最终确认版本_含完整字幕与项目说明_20260927.mp4', count: 3, bytes: 2.35 * GB, reclaimableBytes: 4.7 * GB, files: copyPaths, plainSummary: '这三份文件的内容完全相同。先核对各自保存的位置，选择需要保留的一份，再处理其他副本。', copies: copyPaths.map((value, index) => ({ id: 'copy-' + index, path: value, bytes: 2.35 * GB, plainSummary: '保留这一份时，此路径下的文件不参与重复副本清理。' })) }
      const categories = [{ key: 'files', name: '文件与文件夹', sizeGb: 101.8, files: [{ ...directory, id: 'directory', plainSummary: summary }] }]
      const cleanupGroups = [{ key: 'safe', title: '可放心清理', summary: '浏览器临时缓存', items: [{ id: 'cache-fixture', name: 'cache.tmp', path: 'C:\\Temp\\cache.tmp', bytes: 1024, risk: 'safe', ruleId: 'fixture.cache', ruleLabel: '测试缓存', plainSummary: '测试用的临时缓存文件。' }] }]
      const capacity = { drive, bytes: 140 * GB, files: 840000, unreadable: 7, linksSkipped: 0, duplicateLinks: 0, scannedAt: new Date().toISOString(), usedSpaceDifference: 50 * GB, roots: [directory, { ...directory, name: 'Windows', path: 'C:\\Windows', bytes: 28.7 * GB, summary: 'Windows 系统运行所需的文件，建议保留。', files: 207221 }], issues: [], capacityToken: 'capacity', adviceToken: 'advice', advice: { groups: [{ key: 'confirm', title: '确认不用再删除', items: [{ ...file, itemType: 'file', subtype: 'large', summary: file.plainSummary, impact: '删除后对应的模拟器可能无法启动，需要重新下载镜像。请先确认这个虚拟设备已经不再使用。', action: 'trash-after-confirm' }, { ...app, itemType: 'app', summary: app.purposeSummary, action: 'uninstall', impact: '卸载后将不能继续使用该应用，个人文档需要另行保留。', path: app.location }] }] } }
      const searchItems = [...apps.map(item => ({ ...item, kind: 'software', path: item.location })), { ...file, kind: 'file', canDelete: false },
        { id: 'empty-file', kind: 'file', name: '项目归档说明_空白占位文件_20260927.txt', path: 'C:\\Users\\Tester\\Documents\\项目归档说明_空白占位文件_20260927.txt', bytes: 0, plainSummary: '这是一个空白文本文件，没有正文内容。', canDelete: true },
        { id: 'unknown-app', kind: 'software', name: '便携开发工具_尚未完成空间统计', path: 'D:\\Portable\\DeveloperUtilities\\Application.exe', bytes: null, purposeSummary: '这是一个便携开发工具，当前尚未取得完整的占用容量。' }]
      const removableLarge = { id: 'personal-video', name: '个人旅途录像_已备份_2026.mp4', path: 'D:\\Downloads\\个人旅途录像_已备份_2026.mp4', bytes: 2.3 * GB, plainSummary: '这是保存到下载目录中的个人视频，确认已有备份且不再需要时可以处理。', canDelete: true }
      window.layoutFixture = { copyPaths, file, directory, removableLarge, searchCalls: [], deletedSearchIds: [], deletedLarge: [] }
      removableLarge.path = removableLarge.path.replace(/^D:/, 'C:')
      searchItems.find(item => item.id === 'unknown-app').path = searchItems.find(item => item.id === 'unknown-app').path.replace(/^D:/, 'C:')
      window.layoutFixture.calls = []
      const changed = new Set()
      window.layoutFixture.emitChanges = () => changed.forEach(callback => callback())
      const scopeRequest = (feature, options) => {
        if (options?.root !== 'C:\\') throw Error('fixture requires an explicit C drive scope')
        window.layoutFixture.calls.push(feature)
      }
      apps.forEach((item,index) => {
        const purpose = [['office','办公软件'],['games','游戏平台'],['hardware','硬件与驱动']][index]
        Object.assign(item,{purposeCategory:purpose[0],purposeLabel:purpose[1]})
      })
      window.trashVoidAPI = {
        listDrives: async () => [drive], loadScanCache: async () => ({ drive:location.search.includes('stale=1') ? {...drive,usedGb:188} : drive, categories, cleanupGroups, scanToken: 'layout-scan', cached:true, partial:location.search.includes('stale=1') }),
        scanDrive: async () => { window.layoutFixture.calls.push('daily'); return { drive, categories, cleanupGroups, scanToken: 'layout-rescan' } },
        onFilesChanged: callback => { changed.add(callback); return () => changed.delete(callback) },
        onScanProgress: callback => {window.layoutFixture.scanProgress=callback; return ()=>{}},
        onCleanupProgress: callback => {window.layoutFixture.cleanupProgress=callback; return ()=>{}},
        inspectFile: async target => { window.layoutFixture.inspectionCalls = (window.layoutFixture.inspectionCalls || 0) + 1; return { id: 'inspected-fixture', name: target.split(/[\\/]/).pop(), path: target, bytes: 1024, canDelete: false, what: '个人项目备份文件，用于恢复工作资料。', impact: '删除后可能无法恢复归档内容。' } },
        getApplicationInventory: async () => ({ items: apps, phase: 'complete', warnings: [] }),
        getApplicationDetails: async () => ({ items: apps, phase: 'complete', warnings: [] }),
        getSchedule: async () => ({ enabled: false, registered: false }), getScheduleHistory: async () => ({ runs: [], totalCount: 0, totalBytes: 0 }), aiSettings: async () => ({ enabled: false }),
        getRecycleBinInfo: async () => ({ count: 12, bytes: GB, eligibleCount: 0, eligibleBytes: 0 }),
        listMemoryProcesses: async () => ({ usedGb: 8, totalGb: 16, freeGb: 8, processes: [{ pid: 1234, name: 'LongApplicationProcessName2026.exe', executablePath: file.path, memoryMb: 512, plainSummary: '这是开发工具运行的进程，先确认正在进行的任务，再决定是否退出。' }] }),
        findLeftovers: async () => ({ items: [], token: 'leftovers' }),
        findDuplicates: async (_drive, options) => { scopeRequest('duplicates', options); return { groups: [duplicate], token: 'duplicates', scannedFiles: 123456, partial: true, resultLimited: false, sourceNote:'只展示全文核对一致的副本，全部结果可分页查看。' } },
        findLargeFiles: async (_drive, options) => { scopeRequest('large', options); return { token: 'large-fixture', items: [{ ...file, canDelete: false }, { ...file, id: 'large2', name: 'ProductionDatabaseBackup20260927WithLongUnbrokenVersionIdentifier9876543210123456789.bak', path: 'C:\\Backups\\ProductionDatabaseBackup20260927WithLongUnbrokenVersionIdentifier9876543210123456789.bak', plainSummary: '这是数据库备份文件，可用于恢复数据。删除前请确认已有可用的其他备份。', canDelete: false }, removableLarge], scannedFiles: 123456, partial: true, resultLimited: false, sourceNote:'明确检查所选范围，全部结果可分页查看。' } },
        trashLargeFile: async (token, itemId) => { if (token !== 'large-fixture' || itemId !== removableLarge.id) throw Error('invalid large-file selection'); window.layoutFixture.deletedLarge.push(itemId); return { success: true } },
        scanCapacity: async (_drive, _id, options) => { scopeRequest('capacity', options); return { ...capacity, root: options.root } }, onCapacityProgress: () => () => {}, cancelCapacity: () => {},
        searchLocal: async (query, scope, options) => { scopeRequest('search', options); window.layoutFixture.searchCalls.push({ query, scope, options }); return { items: query === '无结果' ? [] : searchItems, checked: 123456, searchedRoots: [options.root] } },
        onSearchProgress: () => () => {}, cancelSearch: () => {},
        trashSearch: async id => { window.layoutFixture.deletedSearchIds.push(id); return true },
        showItemInFolder: async target => { window.layoutFixture.lastLocation = target },
        getCapacityChildren: async () => ({ children: [{ ...directory, name: '项目归档', hasChildren: false }] })
      }
    })
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port)
    async function checkFrame(name) {
      const frame = page.locator('main.workspace-page > .workspace-panel')
      assert.equal(await frame.count(), 1, `${name} has one shared workspace frame`)
      const metrics = await frame.evaluate(el => {
        const style = getComputedStyle(el), rect = el.getBoundingClientRect()
        const heading = el.querySelector('h1,h2')
        const pageStyle=getComputedStyle(el.parentElement), pageRect=el.parentElement.getBoundingClientRect()
        return { background: style.backgroundColor, border: style.borderTopWidth,
          pageHeight:pageRect.height, viewportHeight:innerHeight, frameHeight:rect.height,
          blockPadding:parseFloat(pageStyle.paddingTop), expectedPadding:parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--page-block')),
          radius: style.borderTopLeftRadius, headingSize: heading && parseFloat(getComputedStyle(heading).fontSize),
          clippedPaths: [...el.querySelectorAll('.item-path')].filter(item => item.scrollWidth > item.clientWidth + 2 || getComputedStyle(item).textOverflow === 'ellipsis').length,
          contentOutside: [...el.querySelectorAll('.more-tip summary > *, .more-tip-detail p, .row-item > *')].some(item => item.getBoundingClientRect().right > rect.right - parseFloat(style.paddingRight) + 1),
          right: rect.right, overflow: document.documentElement.scrollWidth > innerWidth + 2 }
      })
      assert.equal(metrics.background, 'rgb(255, 255, 255)')
      assert.equal(metrics.border, '0px')
      assert.equal(metrics.radius, '0px')
      assert.ok(!metrics.headingSize || metrics.headingSize===22, `${name} consistent heading size`)
      assert.ok(metrics.pageHeight>=metrics.viewportHeight,`${name} fills the viewport`)
      assert.ok(metrics.frameHeight>=metrics.viewportHeight-2*metrics.blockPadding-2,`${name} work area fills remaining height`)
      assert.equal(metrics.blockPadding,metrics.expectedPadding,`${name} uses shared page padding`)
      assert.equal(metrics.overflow, false, `${name} page fits viewport: ` + await page.evaluate(() => JSON.stringify({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth, outside: [...document.querySelectorAll('body *')].filter(el => el.getBoundingClientRect().width && el.getBoundingClientRect().right > innerWidth + 2).slice(-8).map(el => ({ class: el.className, right: el.getBoundingClientRect().right, width: el.getBoundingClientRect().width })) })))
      assert.equal(metrics.clippedPaths, 0, `${name} paths remain readable`)
      assert.equal(metrics.contentOutside, false, `${name} content fits inside the frame`)
    }
    async function checkToolFrame(name) {
      for (const width of [390, 768, 1180]) {
        await page.setViewportSize({ width, height: 900 })
        await checkFrame(name)
        await page.screenshot({ path: path.join(output, name + '-frame-' + width + '.png'), fullPage: true })
      }
    }
    async function checkEmptyScreen(name) {
      const empty=page.locator('main .workspace-empty'); await empty.waitFor()
      for(const viewport of [{width:960,height:600},{width:1180,height:900},{width:1440,height:1080}]) {
        await page.setViewportSize(viewport); await page.evaluate(()=>scrollTo(0,0)); await checkFrame(name)
        const fit=await empty.evaluate(el=>({height:el.getBoundingClientRect().height,bottom:el.getBoundingClientRect().bottom,
          pageHeight:document.documentElement.scrollHeight,overflow:document.documentElement.scrollWidth>innerWidth+2}))
        assert.ok(fit.height>=180 && fit.bottom<=viewport.height && fit.pageHeight<=viewport.height+2,`${name} empty work area adapts without clipping: ${JSON.stringify(fit)}`)
        assert.equal(fit.overflow,false)
        await page.screenshot({path:path.join(output,`${name}-${viewport.width}x${viewport.height}.png`),fullPage:true})
      }
      await page.setViewportSize({width:1180,height:900})
    }
    async function settleDaily() {
      await page.waitForFunction(()=>{
        const stage=document.querySelector('.mascot-stage'), mascot=stage?.querySelector('.home-mascot')
        return mascot && Math.abs(mascot.getBoundingClientRect().width-stage.getBoundingClientRect().width)<2
      })
      await page.locator('.file-inspector').evaluate(el=>Promise.all(el.getAnimations({subtree:true})
        .filter(animation=>animation.effect.getTiming().iterations!==Infinity).map(animation=>animation.finished.catch(()=>{}))))
    }
    await page.locator('.dashboard-content .file-inspector').waitFor()
    assert.equal(await page.locator('.primary-clean').innerText(),'开始扫描')
    assert.deepEqual(await page.evaluate(() => window.layoutFixture.calls), [], 'startup does not scan')
    await page.locator('.primary-clean').click()
    await page.getByRole('button', { name: '一键清理', exact: true }).waitFor()
    assert.equal(await page.locator('.workspace-panel').count(), 0, 'daily cleaning keeps its own layout')
    assert.equal(await page.locator('.space-preview,.risk-strip').count(), 0)
    assert.equal(await page.locator('.workspace-subnav [data-guide="space"]').count(), 1)
    const theme = await page.locator('.workspace-nav').evaluate(el => ({side:getComputedStyle(el).backgroundColor,background:getComputedStyle(document.body).backgroundColor,accent:getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),width:el.getBoundingClientRect().width}))
    assert.equal(theme.side, 'rgb(245, 246, 248)')
    assert.equal(theme.background, 'rgb(255, 255, 255)')
    assert.equal(theme.accent, '#002fa7')
    assert.equal(theme.width, 174)
    assert.equal(await page.locator('.dashboard-heading > span').count(),0)
    const drivePosition=await page.locator('.workspace-drive').evaluate(el=>({bottom:el.getBoundingClientRect().bottom,toolsTop:document.querySelector('.workspace-subnav').getBoundingClientRect().top}))
    assert.ok(drivePosition.bottom < drivePosition.toolsTop,'drive selector sits above the tools')
    assert.equal(await page.locator('.home-schedule').count(),0)
    assert.equal(await page.getByText('定期清理',{exact:true}).count(),0,'daily cleaning has no schedule section')
    await settleDaily()
    const cards = await page.locator('.dashboard-content').evaluate(el => {
      const left = el.querySelector('.clean-stage').getBoundingClientRect(), right = el.querySelector('.file-inspector').getBoundingClientRect()
      return { topDifference: Math.abs(left.top - right.top), widthDifference:Math.abs(left.width-right.width), sideBySide:left.right < right.left, inspectorHeight:right.height, bottom:Math.max(left.bottom,right.bottom) }
    })
    assert.ok(cards.topDifference < 2 && cards.sideBySide && cards.inspectorHeight > 700 && cards.bottom <= 900 && cards.bottom >= 860,'daily regions fill the viewport height and remain side by side')
    assert.ok(cards.widthDifference < 2,'daily modules have equal widths')
    await page.screenshot({ path: path.join(output, 'dashboard-1180.png'), fullPage: true })
    for (const viewport of [{width:960,height:600},{width:1180,height:720},{width:1440,height:1080}]) {
      await page.setViewportSize(viewport)
      await settleDaily()
      const layout = await page.locator('.dashboard-content').evaluate(el => {
        const left = el.querySelector('.clean-stage').getBoundingClientRect(), right = el.querySelector('.file-inspector').getBoundingClientRect()
        const scan = el.querySelector('.primary-clean').getBoundingClientRect(), input = el.querySelector('.inspector-inputs input').getBoundingClientRect()
        const hint = el.querySelector('.inspector-hint').getBoundingClientRect()
        const mascot=el.querySelector('.home-mascot').getBoundingClientRect(), overview=el.querySelector('.clean-overview').getBoundingClientRect(), actions=el.querySelector('.clean-actions').getBoundingClientRect()
        const divider=getComputedStyle(el,'::before'), area=el.getBoundingClientRect()
        return { widths:Math.abs(left.width-right.width), heights:Math.abs(left.height-right.height), bottom:Math.max(left.bottom,right.bottom),
          mascotWidth:mascot.width, mascotHeight:mascot.height,
          centered:Math.abs((overview.top+actions.bottom)/2-(left.top+left.bottom)/2)<2,
          dividerWidth:parseFloat(divider.width), dividerLeft:parseFloat(divider.left), areaWidth:area.width,
          dividerColor:divider.backgroundColor, clicksThrough:divider.pointerEvents==='none',
          leftBorder:getComputedStyle(el.querySelector('.clean-stage')).borderTopWidth,rightBorder:getComputedStyle(el.querySelector('.file-inspector')).borderTopWidth,
          scanBottom:scan.bottom, inputTop:input.top, inputBottom:input.bottom, rightTop:right.top, hintBottom:hint.bottom,
          overflow:document.documentElement.scrollWidth > innerWidth + 2, pageHeight:document.documentElement.scrollHeight }
      })
      assert.ok(layout.widths<2 && layout.heights<2,'daily modules have matching dimensions')
      assert.ok(layout.bottom <= viewport.height && layout.bottom >= viewport.height-32,`modules reach the bottom gutter without clipping: ${JSON.stringify({viewport,layout})}`)
      assert.ok(layout.scanBottom<viewport.height && layout.hintBottom<viewport.height && layout.inputBottom<viewport.height,'all idle controls fit the window')
      assert.ok(layout.inputTop>layout.rightTop+120,'empty-state input uses the work area rather than clustering at the top')
      assert.equal(layout.overflow,false)
      assert.equal(layout.leftBorder,'0px'); assert.equal(layout.rightBorder,'0px','daily columns have no added outer frames')
      assert.ok(Math.abs(layout.mascotWidth-layout.mascotHeight)<1 && layout.mascotWidth>=200,'mascot grows proportionally instead of shrinking in short windows')
      assert.ok(layout.centered,'mascot, status and actions are centered as one group')
      assert.equal(layout.dividerWidth,1,'only a thin divider separates the equal-width columns')
      assert.ok(Math.abs(layout.dividerLeft-layout.areaWidth/2)<1,'divider stays at the exact half-width position')
      assert.equal(layout.dividerColor,'rgb(230, 232, 238)'); assert.ok(layout.clicksThrough)
      assert.ok(layout.pageHeight<=viewport.height+2,'idle page does not introduce unnecessary vertical scroll')
      await page.screenshot({path:path.join(output,`dashboard-${viewport.width}x${viewport.height}.png`),fullPage:true})
    }
    await page.setViewportSize({width:1180,height:900})
    await page.evaluate(() => window.layoutFixture.emitChanges())
    await page.getByRole('button', { name: '开始扫描', exact: true }).waitFor()
    assert.equal(await page.locator('.cleanup-preview').count(),0,'stale scan cannot show a current cleaning list')
    for (const viewport of [{width:1180,height:900},{width:960,height:600}]) {
      await page.setViewportSize(viewport)
      await settleDaily()
      const staleLayout=await page.locator('.dashboard-content').evaluate(el=>({
        bottom:el.getBoundingClientRect().bottom,scanBottom:el.querySelector('.primary-clean').getBoundingClientRect().bottom,
        height:document.documentElement.scrollHeight
      }))
      assert.ok(staleLayout.bottom>=viewport.height-32 && staleLayout.scanBottom<viewport.height && staleLayout.height<=viewport.height+2,'stale daily page fills the window with visible rescan action')
      await page.screenshot({path:path.join(output,`dashboard-stale-${viewport.width}x${viewport.height}.png`),fullPage:true})
    }
    await page.setViewportSize({width:1180,height:900})
    await page.getByRole('button',{name:'开始扫描',exact:true}).click()
    await page.getByRole('heading',{name:'可放心清理 1.0 KB',exact:true}).waitFor()
    await settleDaily()
    const idleHeadingY=(await page.locator('.inspector-heading').boundingBox()).y
    await page.locator('.mascot-swap').click()
    assert.equal(await page.locator('.home-mascot.is-frog').count(),1,'alternative mascot remains available')
    const frog=await page.locator('.home-mascot').boundingBox()
    assert.ok(Math.abs(frog.width-frog.height)<1,'frog uses the same proportional sizing')
    await page.screenshot({path:path.join(output,'dashboard-frog-1180.png'),fullPage:true})
    await page.locator('.mascot-swap').click()
    await page.evaluate(()=>{
      window.layoutFixture.inspectOriginal=window.trashVoidAPI.inspectFile
      window.trashVoidAPI.inspectFile=target=>new Promise(resolve=>{
        window.layoutFixture.completeInspection=()=>resolve(window.layoutFixture.inspectOriginal(target))
      })
    })
    await page.getByRole('textbox', { name: '文件或文件夹完整路径' }).fill(await page.evaluate(() => window.layoutFixture.directory.path + '\\重要归档文件_2026_最终确认版本.zip'))
    await page.getByRole('button', { name: '看用途', exact: true }).click()
    await page.locator('.file-inspector.is-active:not(.has-result)').waitFor()
    await settleDaily()
    assert.ok((await page.locator('.inspector-heading').boundingBox()).y<idleHeadingY-80,'entry moves upward as analysis starts, not only after results arrive')
    await page.screenshot({path:path.join(output,'dashboard-inspecting-1180.png'),fullPage:true})
    await page.evaluate(()=>window.layoutFixture.completeInspection())
    await page.locator('.file-inspector .inspector-result').waitFor()
    assert.ok((await page.locator('.inspector-heading').boundingBox()).y<idleHeadingY-80,'entry stays raised to make room for results')
    assert.equal(await page.locator('.inspector-path').evaluate(el => el.scrollWidth > el.clientWidth + 2), false)
    await page.setViewportSize({width:960,height:600})
    await page.locator('.inspector-actions').scrollIntoViewIfNeeded()
    assert.ok(await page.locator('.inspector-actions').isVisible(),'expanded file actions remain accessible on short windows')
    assert.equal(await page.locator('.dashboard-page').evaluate(el=>el.scrollWidth>el.clientWidth+2),false)
    await page.screenshot({path:path.join(output,'dashboard-inspection-960x600.png'),fullPage:true})
    await page.setViewportSize({width:1180,height:900})
    await page.evaluate(()=>scrollTo(0,0))
    await page.screenshot({ path: path.join(output, 'dashboard-inspection-1180.png'), fullPage: true })
    await page.evaluate(()=>{window.trashVoidAPI.inspectFile=async()=>{throw Error('无法读取测试文件，请重新选择。')}})
    await page.getByRole('button',{name:'看用途',exact:true}).click()
    await page.locator('.inspector-error').waitFor(); await settleDaily()
    assert.equal(await page.locator('.inspector-result').count(),0)
    assert.ok((await page.locator('.inspector-heading').boundingBox()).y<idleHeadingY-80,'failed analysis keeps controls and explanation at the top')
    await page.screenshot({path:path.join(output,'dashboard-inspection-error-1180.png'),fullPage:true})
    await page.evaluate(()=>{window.trashVoidAPI.inspectFile=window.layoutFixture.inspectOriginal})
    await page.getByRole('button',{name:'看用途',exact:true}).click()
    await page.locator('.inspector-result').waitFor()
    await page.evaluate(()=>{
      window.trashVoidAPI.inspectFile=async target=>({id:'folder-size-fixture',name:'BaiduNetdiskDownload',path:target,kind:'folder',folderBytes:1024,
        sizeNote:'仅读取文件属性，不读取内容；无法读取的项目会标为部分统计。',what:'这是用于保存下载内容的文件夹。',canDelete:false})
      window.trashVoidAPI.measureInspectedFolder=()=>new Promise(resolve=>{window.layoutFixture.finishFolderScan=resolve})
      window.trashVoidAPI.cancelFolderSize=async()=>window.layoutFixture.finishFolderScan({bytes:0,partial:true,cancelled:true,unreadableCount:0,skipped:0})
    })
    await page.getByRole('textbox',{name:'文件或文件夹完整路径'}).fill('D:\\BaiduNetdiskDownload')
    await page.getByRole('button',{name:'看用途',exact:true}).click()
    for(const [index,result] of [
      {bytes:10171187,partial:false,cancelled:false,unreadableCount:0,skipped:0},
      {bytes:10171187,partial:true,cancelled:false,unreadableCount:3,skipped:2},
      {bytes:10171187,partial:true,cancelled:false,unreadableCount:0,skipped:2}
    ].entries()) {
      await page.getByRole('button',{name:index?'重新统计文件夹大小':'完整统计文件夹大小',exact:true}).click()
      await page.locator('.folder-size-progress').waitFor()
      assert.ok(await page.getByRole('button',{name:'取消统计',exact:true}).isVisible())
      await page.evaluate(result=>window.layoutFixture.finishFolderScan(result),result)
      await page.getByRole('button',{name:'重新统计文件夹大小',exact:true}).waitFor()
      assert.equal(await page.getByRole('button',{name:'完整统计文件夹大小',exact:true}).count(),0)
      const badge=await page.locator('.inspector-size-badge').innerText()
      assert.match(badge,index ? /至少 9\.7 MB · 部分统计/ : /9\.7 MB · 完整统计/)
      if(index) {
        const notice=await page.locator('.folder-size-status').innerText()
        assert.match(notice,/跳过 2 个/)
        if(index===1) assert.match(notice,/无法读取 3 项/)
        assert.ok(!notice.startsWith('，')); assert.ok(!notice.includes('MB'))
      } else {
        assert.equal(await page.locator('.folder-size-status').count(),0,'complete folder result is shown only in the blue badge')
        assert.equal((await page.locator('.inspector-result').innerText()).match(/完整统计/g)?.length,1)
        await page.screenshot({path:path.join(output,'folder-size-single-result.png'),fullPage:true})
      }
    }
    await page.getByRole('button',{name:'重新统计文件夹大小',exact:true}).click()
    await page.getByRole('button',{name:'取消统计',exact:true}).click()
    await page.getByRole('button',{name:'重新统计文件夹大小',exact:true}).waitFor()
    assert.match(await page.locator('.inspector-size-badge').innerText(),/0 B · 已取消/)
    assert.equal(await page.locator('.folder-size-status').count(),0,'cancelled result also has no duplicated status')
    await page.evaluate(()=>{window.trashVoidAPI.inspectFile=window.layoutFixture.inspectOriginal})
    await page.evaluate(()=>{
      window.trashVoidAPI.inspectFile=async target=>({...await window.layoutFixture.inspectOriginal(target),what:'',roleKind:'unknown'})
    })
    await page.getByRole('button',{name:'看用途',exact:true}).click()
    await page.getByText('具体用途暂未确认。',{exact:true}).waitFor()
    assert.equal(await page.locator('.inspector-purpose').innerText(),'具体用途暂未确认。')
    assert.match(await page.locator('.inspector-advice').innerText(),/清理结论.*暂不建议.*尚未确认/)
    await page.evaluate(()=>{
      window.trashVoidAPI.inspectFile=async target=>({...await window.layoutFixture.inspectOriginal(target),name:'着色器缓存.data',what:'这是预编译的着色器缓存，供游戏准备画面。',roleKind:'shader-cache',explanationVersion:6})
    })
    await page.getByRole('button',{name:'看用途',exact:true}).click()
    await page.getByText('着色器缓存.data',{exact:true}).waitFor()
    const directPurpose=await page.locator('.inspector-purpose').innerText()
    assert.match(directPurpose,/提前准备好的画面处理数据/)
    assert.doesNotMatch(directPurpose,/预编译|着色器/)
    assert.ok(await (await fileMenu(page, page.locator('.inspector-actions'))).getByRole('button',{name:'删除（移入回收站）',exact:true}).isDisabled(),'wording does not change deletion permission')
    await page.keyboard.press('Escape')
    await page.screenshot({path:path.join(output,'plain-cache-description.png'),fullPage:true})
    await page.evaluate(()=>{window.trashVoidAPI.inspectFile=window.layoutFixture.inspectOriginal})
    await page.locator('.workspace-nav-links').getByRole('button', { name: '更多', exact: true }).click()
    await page.locator('.more-tip').first().locator('summary').click()
    await checkToolFrame('more')
    await page.getByRole('button', { name: '新手指引', exact: true }).click()
    const { onboardingSteps } = await import('../src/data/onboarding.mjs')
    const guideSteps = onboardingSteps(), guideTargets = guideSteps.map(step => step.target)
    for (const [index, guideTarget] of guideTargets.entries()) {
      await page.getByText(`新手指引 ${index + 1} / ${guideTargets.length}`, { exact: true }).waitFor()
      if(guideSteps[index].overview){
        await page.waitForFunction(()=>document.querySelectorAll('.guide-highlight,.guide-arrow line').length===0)
        assert.equal(await page.locator('.guide-start-list li').count(),guideSteps[index].routes.length)
      }else{
        const target = await page.locator(`[data-guide="${guideTarget}"]`).boundingBox(), highlight = await page.locator('.guide-highlight').boundingBox()
        assert.ok(target && highlight && Math.abs(target.x - highlight.x) < 8 && Math.abs(target.y - highlight.y) < 8, `${guideTarget} guide target`)
      }
      if (guideTarget === 'large') assert.match(await page.locator('.first-guide').textContent(), /允许删除的文件移入回收站/)
      if (index < guideTargets.length - 1) await page.locator('.first-guide .guide-next').click()
    }
    await page.locator('.first-guide').getByRole('button', { name: '开始使用', exact: true }).click()
    await page.setViewportSize({ width: 768, height: 900 })
    assert.equal(await page.locator('.dashboard-content').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 2)
    const narrowCards = await page.locator('.dashboard-content').evaluate(el => {
      const left = el.querySelector('.clean-stage').getBoundingClientRect(), right = el.querySelector('.file-inspector').getBoundingClientRect()
      return { topDifference: Math.abs(left.top - right.top), widthDifference:Math.abs(left.width-right.width), sideBySide: left.right < right.left }
    })
    assert.ok(narrowCards.sideBySide && narrowCards.topDifference < 2)
    assert.ok(narrowCards.widthDifference < 2,'narrow daily modules remain equal width')
    assert.equal(await page.locator('.dashboard-page').evaluate(el => el.scrollWidth > el.clientWidth + 2), false)
    await page.screenshot({ path: path.join(output, 'dashboard-768.png'), fullPage: true })
    await page.setViewportSize({ width: 1180, height: 900 })
    async function checkLayout(name, selector) {
      const table = page.locator(selector).first(); await table.waitFor()
      for (const viewport of [{width:960,height:600},{width:1180,height:900},{width:1440,height:1080},{width:768,height:900}]) {
        const {width}=viewport
        await page.setViewportSize(viewport)
        await checkFrame(name)
        const metrics = await table.evaluate(el => {
          const truncated = [...el.querySelectorAll('.data-title,.data-subtitle,.data-path,.data-ellipsis')].filter(item => item.getBoundingClientRect().width > 0).filter(item => {
            const style = getComputedStyle(item)
            return style.textOverflow === 'ellipsis' || item.scrollWidth > item.clientWidth + 2 || item.scrollHeight > item.clientHeight + 2 || item.getBoundingClientRect().height < 1
          }).map(item => item.textContent)
          const rows = [...el.querySelectorAll('.data-row')]
          const collisions = rows.some(row => [...row.children].some(child => child.getBoundingClientRect().right > row.getBoundingClientRect().right + 1))
          const buttonsOutside = rows.some(row => [...row.querySelectorAll('.data-actions button')].some(button => button.getBoundingClientRect().right > button.closest('.data-actions').getBoundingClientRect().right + 1))
          return { truncated, collisions, buttonsOutside, rowHeights: rows.map(row => row.getBoundingClientRect().height), localOverflow: el.scrollWidth > el.clientWidth + 2, pageOverflow: document.documentElement.scrollWidth > innerWidth + 1 }
        })
        assert.deepEqual(metrics.truncated, [], `${name} text clipping at ${width}`)
        assert.equal(metrics.collisions, false, `${name} column collision at ${width}`)
        assert.equal(metrics.buttonsOutside, false, `${name} buttons outside column at ${width}`)
        assert.equal(metrics.pageOverflow, false, `${name} page overflow at ${width}`)
        if (width >= 960) assert.equal(metrics.localOverflow, false, `${name} unnecessary horizontal scrolling at ${width}`)
        assert.ok(metrics.rowHeights.every(height => height >= 80), `${name} row spacing`)
        if (width !== 768) { await page.evaluate(() => window.scrollTo(0, 0)); await page.screenshot({ path: path.join(output, name + '-' + width + '.png'), fullPage: true }) }
      }
      await page.setViewportSize({ width: 1180, height: 900 })
    }
    await page.getByRole('button', { name: '应用', exact: true }).click()
    await checkLayout('applications', '.application-list')
    assert.equal(await page.locator('.application-purpose-heading').count(),0,'default list is not grouped')
    assert.deepEqual(await page.locator('.application-expand').allInnerTexts(),['Steam','Microsoft Office 家庭和学生版 2021 - zh-cn','NVIDIA Graphics Driver / 图形驱动程序与设备组件'])
    await page.locator('.application-toolbar .el-select').nth(1).click()
    await page.getByRole('option',{name:'按用途分类',exact:true}).click()
    assert.deepEqual(await page.locator('.application-purpose-heading h3').allInnerTexts(),['游戏平台','办公软件','硬件与驱动'])
    assert.equal(await page.locator('.application-row').count(),3,'classification does not hide other purposes')
    await page.locator('.application-toolbar .el-select').nth(1).click()
    await page.getByRole('option',{name:'所有用途',exact:true}).click()
    assert.equal(await page.locator('.application-purpose-heading').count(),0)
    assert.equal(await page.locator('.application-row').count(), 3)
    const officeRow = page.locator('.application-row').filter({hasText:'Microsoft Office 家庭和学生版 2021 - zh-cn'})
    await officeRow.locator('.application-expand').click()
    await officeRow.locator('.application-details').waitFor()
    assert.match(await page.locator('.application-list').textContent(), /16\.0\.20326\.20158/)
    await page.waitForFunction(() => [...document.querySelectorAll('.el-select__popper')].every(el => getComputedStyle(el).display === 'none'))
    for (const width of [1180, 960, 620, 390]) {
      await page.setViewportSize({ width, height: 900 })
      const layout = await officeRow.locator('.application-details').evaluate(el => {
        const path = el.querySelector('.data-path'), metadata = el.querySelector('.application-metadata'), button = el.querySelector('.file-action-trigger')
        const address = path.getBoundingClientRect(), information = metadata.getBoundingClientRect(), options = button.getBoundingClientRect(), frame = el.getBoundingClientRect()
        return { sameBlock: path.parentElement === metadata.parentElement, belowPath: information.top >= address.bottom + 5,
          informationRight: information.right, optionsLeft: options.left, optionsRight: options.right,
          frameRight: frame.right, padding: parseFloat(getComputedStyle(el).paddingRight), font: getComputedStyle(metadata).fontSize,
          overflow: document.documentElement.scrollWidth > innerWidth + 1 }
      })
      assert.ok(layout.sameBlock && layout.belowPath, 'metadata stays below the left-hand address')
      assert.ok(layout.informationRight <= layout.optionsLeft && Math.abs(layout.optionsRight - layout.frameRight + layout.padding) <= 1, 'options align to the right without overlapping text')
      assert.equal(layout.font, '12px')
      assert.equal(layout.overflow, false, JSON.stringify({ width, layout, outside: await page.evaluate(() => [...document.querySelectorAll('body *')].filter(el => el.getBoundingClientRect().width && el.getBoundingClientRect().right > innerWidth + 2).slice(-8).map(el => ({ class: el.className, right: el.getBoundingClientRect().right }))) }))
      await page.screenshot({ path: path.join(output, 'application-metadata-left-' + width + '.png'), fullPage: true })
    }
    await page.setViewportSize({ width: 1180, height: 900 })
    await officeRow.getByRole('button', {name:'收起 Microsoft Office 家庭和学生版 2021 - zh-cn',exact:true}).click()
    assert.equal(await officeRow.locator('.application-details').count(),0)
    await officeRow.locator('.application-expand').click()
    assert.ok(await officeRow.locator('.application-details').isVisible())
    await page.getByRole('textbox', { name: '搜索应用', exact: true }).fill('家庭和学生版')
    await page.waitForFunction(() => document.querySelectorAll('.application-row').length === 1)
    assert.equal(await page.locator('.application-row').count(), 1)
    await page.getByRole('textbox', { name: '搜索应用', exact: true }).fill('')
    await page.evaluate(() => { document.body.style.minHeight = '2400px'; window.scrollTo(0, 700) })
    await page.waitForFunction(() => window.scrollY > 300)
    await page.locator('.workspace-subnav').getByRole('button', { name: '日常清理', exact: true }).click()
    await page.waitForFunction(() => window.scrollY === 0)
    await page.evaluate(() => window.scrollTo(0, 700))
    await page.waitForFunction(() => window.scrollY > 300)
    await page.locator('.workspace-subnav').getByRole('button', { name: '日常清理', exact: true }).click()
    await page.waitForFunction(() => window.scrollY === 0)
    await page.evaluate(() => { document.body.style.minHeight = '' })
    await page.locator('.workspace-nav-links').getByRole('button', { name: '回收站', exact: true }).click()
    await page.getByText('当前可恢复内容', { exact: true }).waitFor()
    assert.equal(await page.locator('.advanced-panel .panel-title').count(),0,'recycle keeps only the main heading')
    await checkToolFrame('recycle')
    await page.locator('.workspace-nav-links').getByRole('button', { name: '设置', exact: true }).click()
    await checkToolFrame('settings')
    assert.match(await page.locator('[aria-label="软件版本"]').innerText(),/版本 0\.1\.0.*更新标记 \d{14}/)
    await page.locator('.feature-card').filter({ hasText: '智能解释' }).click()
    await checkToolFrame('ai-settings')
    assert.equal(await page.getByText('AI 解释',{exact:true}).count(),1,'AI switch has one visible label')
    await page.locator('.workspace-nav-links').getByRole('button', { name: '更多', exact: true }).click()
    await page.getByRole('button', { name: '运行内存', exact: true }).click()
    await page.getByText('LongApplicationProcessName2026.exe', { exact: true }).waitFor()
    assert.equal(await page.locator('.advanced-panel .panel-title').count(),0,'memory keeps only the main heading')
    await checkToolFrame('memory')
    await page.locator('.workspace-nav-links').getByRole('button', { name: '更多', exact: true }).click()
    await page.getByRole('button', { name: '卸载残留', exact: true }).click()
    await checkToolFrame('leftovers')
    await page.locator('.workspace-subnav').getByRole('button', { name: '日常清理', exact: true }).click()
    await page.getByRole('button', { name: '重复文件', exact: true }).click()
    // No scope picker: the drive root is already the scope, so the button starts ready.
    assert.equal(await page.getByRole('button', { name: '开始扫描', exact: true }).isDisabled(), false, '整盘范围默认就绪')
    await page.getByRole('button', { name: '开始扫描', exact: true }).click()
    assert.equal(await page.getByRole('heading',{name:'重复文件',exact:true}).count(),1)
    assert.equal(await page.locator('.advanced-panel .panel-title').count(),0)
    assert.ok(await page.locator('.advanced-heading').getByRole('button',{name:'重新扫描此范围',exact:true}).isVisible())
    await checkLayout('duplicates', '.duplicate-list')
    const duplicateNote=await page.locator('.advanced-panel > .panel-note').innerText()
    assert.match(duplicateNote,/未读到或已排除的位置.*已确认的内容/s)
    assert.match(duplicateNote,/全部结果可分页/); assert.doesNotMatch(duplicateNote,/4000|最多.*50|扫描上限/)
    assert.equal(await page.locator('.analysis-risk-dot').count(), 0)
    await fileAction(page, page.locator('.duplicate-group .data-actions').first(), '查看副本')
    await checkLayout('duplicate-copies', '.duplicate-copies')
    await page.locator('.duplicate-copy').nth(1).locator('.el-radio').click()
    assert.ok(await page.locator('.duplicate-copy').nth(1).getByRole('radio').isChecked())
    await fileAction(page, page.locator('.duplicate-copy').nth(1), '位置')
    assert.equal(await page.evaluate(() => window.layoutFixture.lastLocation === window.layoutFixture.copyPaths[1]), true)
    await page.getByRole('button', { name: '大文件', exact: true }).click()
    await page.getByRole('button', { name: '开始扫描', exact: true }).click()
    assert.equal(await page.getByText('全局大文件',{exact:true}).count(),0)
    assert.ok(await page.locator('.advanced-heading').getByRole('button',{name:'重新扫描此范围',exact:true}).isVisible())
    await checkLayout('large-files', '.large-file-list')
    const inspectionsBefore = await page.evaluate(() => window.layoutFixture.inspectionCalls || 0)
    assert.equal(await page.locator('.large-file-entry .advanced-item-main .data-subtitle').count(), 0, 'large files do not render automatic explanations')
    await page.locator('.large-file-entry .local-file-title').first().click()
    const localDetails = page.getByRole('dialog', { name: '用途与处理影响', exact: true })
    await localDetails.locator('.local-purpose').waitFor()
    assert.equal(await page.evaluate(() => window.layoutFixture.inspectionCalls), inspectionsBefore + 1, 'clicking a filename starts one local inspection')
    await localDetails.getByRole('button', { name: '知道了', exact: true }).click()
    let largeNote=await page.locator('.advanced-panel > .panel-note').innerText()
    assert.match(largeNote,/全部结果可分页/)
    assert.match(largeNote,/未读到或已排除的位置/); assert.doesNotMatch(largeNote,/120000|60 秒|最多.*50/)
    await page.evaluate(()=>{
      window.layoutFixture.originalLarge=window.trashVoidAPI.findLargeFiles
      window.trashVoidAPI.findLargeFiles=async(...args)=>({...await window.layoutFixture.originalLarge(...args),sourceNote:''})
    })
    await page.locator('.advanced-heading').getByRole('button',{name:'重新扫描此范围',exact:true}).click()
    await page.getByText('所选范围内有未读到或已排除的位置，只显示已确认的内容。',{exact:false}).waitFor()
    largeNote=await page.locator('.advanced-panel > .panel-note').innerText()
    assert.match(largeNote,/已检查 123456 个文件/); assert.doesNotMatch(largeNote,/50 项|扫描上限/,'no obsolete cap appears when the source note is unavailable')
    await page.evaluate(()=>{window.trashVoidAPI.findLargeFiles=window.layoutFixture.originalLarge})
    await page.evaluate(()=>{
      window.layoutFixture.originalAiSettings=window.trashVoidAPI.aiSettings
      window.layoutFixture.aiRequests=0
      window.trashVoidAPI.aiSettings=async()=>({enabled:true})
      window.trashVoidAPI.aiPreview=async()=>({objectType:'文件'})
      window.trashVoidAPI.aiAnalyze=async()=>{window.layoutFixture.aiRequests++;return{text:'测试解释',sources:[]}}
    })
    await aiRecognition(page, page.locator('.large-file-entry').first(), '识别')
    const aiConfirmation=page.getByRole('dialog',{name:'AI 分析',exact:true})
    await aiConfirmation.waitFor()
    assert.match(await aiConfirmation.innerText(),/不上传文件(?:内容|正文)/)
    assert.match(await aiConfirmation.innerText(),/不会删除、移动或修改文件.*可能收费/s)
    await aiConfirmation.getByRole('button',{name:'取消',exact:true}).click()
    await page.getByRole('dialog', { name: '用途与处理影响', exact: true }).getByRole('button', { name: '知道了', exact: true }).click()
    assert.equal(await page.evaluate(()=>window.layoutFixture.aiRequests),0,'cancelled explanation never starts a model call')
    await page.evaluate(()=>{window.trashVoidAPI.aiSettings=window.layoutFixture.originalAiSettings})
    assert.equal(await page.locator('.analysis-risk-dot').count(), 0)
    const protectedLarge = page.locator('.large-file-entry').filter({ hasText: 'Android_API_36' })
    const protectedLargeMenu = await fileMenu(page, protectedLarge)
    assert.ok(await protectedLargeMenu.getByRole('button', { name: '删除（移入回收站）', exact: true }).isDisabled())
    assert.ok(await protectedLargeMenu.locator('.data-action-note').isVisible())
    const personalLarge = page.locator('.large-file-entry').filter({ hasText: '个人旅途录像' })
    await fileAction(page, personalLarge, '删除（移入回收站）')
    await page.getByRole('dialog', { name: '确认删除文件', exact: true }).getByRole('button', { name: '取消', exact: true }).click()
    assert.deepEqual(await page.evaluate(() => window.layoutFixture.deletedLarge), [])
    await fileAction(page, personalLarge, '删除（移入回收站）')
    await page.getByRole('dialog', { name: '确认删除文件', exact: true }).getByRole('button', { name: '移入回收站', exact: true }).click()
    await page.waitForFunction(() => !document.querySelector('.large-file-entry')?.textContent?.includes('个人旅途录像') && document.querySelectorAll('.large-file-entry').length === 2)
    assert.deepEqual(await page.evaluate(() => window.layoutFixture.deletedLarge), ['personal-video'])
    await page.getByRole('button', { name: '空间', exact: true }).click()
    await checkEmptyScreen('space-empty')
    await page.getByRole('button', { name: '开始统计', exact: true }).click()
    await page.getByRole('button', { name: '磁盘目录', exact: true }).click()
    await checkLayout('space-directories', '.directory-list')
    assert.equal(await page.locator('.space-description .data-subtitle').count(), 0, 'directory lists do not render automatic explanations')
    await fileAction(page, page.locator('.directory-list .data-row').first(), '下一级')
    await page.getByRole('heading', { name: '用户资料与长期项目备份_2026_完整目录', exact: true }).waitFor()
    assert.match(await page.locator('.directory-list').textContent(), /项目归档/)
    await page.getByRole('button', { name: '返回统计根目录', exact: true }).click()
    await page.getByRole('button', { name: '清理建议', exact: true }).click()
    await checkLayout('space-advice', '.advice-confirm .advice-list')
    await page.locator('.advice-heading').filter({ hasText: '应用' }).click()
    assert.ok(await (await fileMenu(page, page.locator('.advice-list .data-row').filter({ hasText: 'Microsoft Office' }).locator('.data-actions'))).getByRole('button', { name: '卸载', exact: true }).isVisible())
    await page.keyboard.press('Escape')
    assert.equal(await page.getByRole('button', { name: '应用与快速扫描', exact: true }).count(), 0)
    assert.equal(await page.locator('.quick-list,.space-categories').count(), 0)
    await page.getByRole('button', { name: '导出分析报告', exact: true }).click()
    await checkToolFrame('reports')
    assert.equal(await page.getByRole('heading',{name:'报告导出',exact:true}).count(),1)
    assert.equal(await page.locator('.advanced-panel .panel-title').count(),0)
    assert.match(await page.locator('.advanced-panel > .panel-note').innerText(),/完整文件路径.*分享前请检查隐私/)
    await page.locator('.workspace-subnav').getByRole('button', { name: '日常清理', exact: true }).click()
    await page.getByRole('button', { name: '查看与选择清理内容', exact: true }).click()
    await page.locator('.plan-toggle').first().click()
    assert.equal(await page.locator('.cleanup-item').count(), 1)
    assert.equal(await page.locator('.risk-dot,.risk-legend').count(), 0)
    assert.equal(await page.locator('.cleanup-item .item-check').count(), 0)
    assert.match(await page.locator('.cleanup-bar').innerText(), /将处理 1 个文件/)
    assert.equal(await page.locator('.cleanup-summary').count(),0,'no empty or duplicate summary above the plan')
    assert.equal(await page.locator('.cleanup-scan-details').count(),0,'scan explanation block was removed')
    await page.getByRole('button', { name: '调整项目', exact: true }).click()
    await page.getByRole('dialog', { name: '调整本次清理', exact: true }).locator('summary').first().click()
    assert.equal(await page.getByRole('dialog', { name: '调整本次清理', exact: true }).getByRole('checkbox', { name: '选择 cache.tmp', exact: true }).isChecked(), true)
    await page.getByRole('button', { name: '完成调整', exact: true }).click()
    await page.getByRole('button', { name: '返回空间清理', exact: true }).click()
    await page.locator('.workspace-nav-links').getByRole('button', { name: '搜索', exact: true }).click()
    await checkEmptyScreen('search-initial')
    await page.getByRole('textbox', { name: '搜索名称或路径', exact: true }).fill('项目')
    await page.getByRole('button', { name: '不限大小', exact: true }).click()
    await page.locator('form').getByRole('button', { name: '搜索', exact: true }).click()
    await checkLayout('search', '.search-results')
    const expandSearchGroups = async () => {
      const headings = page.locator('.search-folder-heading')
      for (let i = 0; i < await headings.count(); i++) {
        if (await headings.nth(i).getAttribute('aria-expanded') === 'false') await headings.nth(i).click()
      }
    }
    await expandSearchGroups()
    assert.equal(await page.locator('.search-result').count(), 6)
    assert.ok(await page.locator('.search-result .local-file-title').count() > 0, 'file search names open on-demand explanations')
    assert.deepEqual(await page.evaluate(() => window.layoutFixture.searchCalls[0]), { query: '项目', scope: 'C:', options: { root: 'C:\\', minFileMB: 0, minSoftwareMB: 0, kind: 'all' } })
    const protectedRow = page.locator('.search-result').filter({ hasText: 'Android_API_36' })
    const protectedMenu = await fileMenu(page, protectedRow)
    assert.ok(await protectedMenu.getByRole('button', { name: '删除（移入回收站）', exact: true }).isDisabled())
    assert.ok(await protectedMenu.locator('.data-action-note').isVisible())
    await protectedMenu.getByRole('button', { name: '位置', exact: true }).click()
    assert.equal(await page.evaluate(() => window.layoutFixture.lastLocation === window.layoutFixture.file.path), true)
    const emptyRow = page.locator('.search-result').filter({ hasText: '空白占位文件' })
    assert.equal(await emptyRow.locator('.data-size').textContent(), '0 B')
    assert.match(await page.locator('.search-result').last().textContent(), /大小未知/)
    await page.getByRole('button', { name: '大小：从大到小', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('.search-result .data-size')?.textContent === '0 B')
    await fileAction(page, emptyRow, '删除（移入回收站）')
    await page.getByRole('dialog', { name: '确认删除文件', exact: true }).getByRole('button', { name: '取消', exact: true }).click()
    assert.deepEqual(await page.evaluate(() => window.layoutFixture.deletedSearchIds), [])
    await page.locator('.filters .el-select').click()
    await page.getByRole('option', { name: '只搜应用', exact: true }).click()
    await expandSearchGroups()
    await page.waitForFunction(() => document.querySelectorAll('.search-result').length === 4)
    for (const row of await page.locator('.search-result').all()) {
      assert.equal(await (await fileMenu(page, row)).getByRole('button', { name: '卸载', exact: true }).count(), 1)
    }
    await page.keyboard.press('Escape')
    await page.getByRole('textbox', { name: '搜索名称或路径', exact: true }).fill('无结果')
    await page.locator('form').getByRole('button', { name: '搜索', exact: true }).click()
    await page.getByText('当前条件下没有结果，可降低最小大小、切换磁盘或输入完整路径', { exact: true }).waitFor()
    await checkEmptyScreen('search-empty')
    await page.evaluate(() => { document.body.style.minHeight = '2400px'; window.scrollTo(0, 700) })
    await page.waitForFunction(() => window.scrollY > 300)
    await page.locator('.workspace-subnav').getByRole('button', { name: '日常清理', exact: true }).click()
    await page.waitForFunction(() => window.scrollY === 0)
    await page.evaluate(() => { document.body.style.minHeight = '' })
    await page.evaluate(()=>{
      window.trashVoidAPI.findLargeFiles=async()=>({items:[],token:'empty-large',scannedFiles:0,partial:false})
      window.trashVoidAPI.findDuplicates=async()=>({groups:[],token:'empty-duplicates',scannedFiles:0,partial:false})
    })
    for(const [tab,name] of [['大文件','large-empty'],['重复文件','duplicates-empty']]) {
      await page.getByRole('button',{name:tab,exact:true}).click()
      await page.getByRole('button', { name: '开始扫描', exact: true }).click()
      await page.locator('.advanced-panel > .panel-note').waitFor()
      await checkEmptyScreen(name)
    }
    await page.getByRole('button',{name:'应用',exact:true}).click()
    await page.getByRole('textbox',{name:'搜索应用',exact:true}).fill('不存在的应用')
    await checkEmptyScreen('applications-empty')
    // Exercise busy wording through mocked IPC only; no user files are touched.
    await page.goto(page.url().split('?')[0])
    await page.getByRole('button',{name:'开始扫描',exact:true}).click()
    await page.getByRole('button',{name:'一键清理',exact:true}).waitFor()
    await page.evaluate(()=>{
      window.trashVoidAPI.cleanup=(token,ids,allowCaution)=>new Promise(resolve=>{
        window.layoutFixture.cleanupRequest={token,ids,allowCaution}
        window.layoutFixture.finishCleanup=()=>resolve({status:'done',count:1,bytes:1024,failed:0,results:[]})
      })
    })
    await page.getByRole('button',{name:'一键清理',exact:true}).click()
    await page.evaluate(()=>window.layoutFixture.cleanupProgress({completed:1,total:2,name:'cache.tmp',itemId:'cache-fixture',status:'trashed',count:1}))
    await page.getByRole('heading',{name:'正在清理 50%',exact:true}).waitFor()
    await page.locator('.home-mascot .meal .debris-icon').first().waitFor()
    assert.ok(await page.locator('.home-mascot .meal .debris-icon').first().evaluate(el => parseFloat(getComputedStyle(el).width) > 10), 'shared cleanup icons retain their size')
    assert.equal(await page.locator('.primary-clean').innerText(),'正在清理…','cleaning percentage appears only in the heading')
    assert.deepEqual(await page.evaluate(()=>window.layoutFixture.cleanupRequest.ids),['cache-fixture'])
    assert.equal(await page.evaluate(()=>window.layoutFixture.cleanupRequest.allowCaution),false)
    await page.evaluate(()=>window.layoutFixture.finishCleanup())
    await page.getByRole('heading',{name:'已放入回收站 1.0 KB',exact:true}).waitFor()
    await page.evaluate(()=>{
      const original=window.trashVoidAPI.scanDrive
      window.trashVoidAPI.scanDrive=(drive,scanId)=>new Promise(resolve=>{
        window.layoutFixture.scanId=scanId
        window.layoutFixture.finishScan=()=>resolve(original(drive,scanId))
      })
    })
    await page.getByRole('button',{name:'再次扫描',exact:true}).click()
    await page.evaluate(()=>window.layoutFixture.scanProgress({scanId:window.layoutFixture.scanId,progress:35,phase:'正在检查缓存'}))
    await page.getByRole('heading',{name:'正在检查缓存 35%',exact:true}).waitFor()
    assert.equal(await page.locator('.primary-clean').innerText(),'扫描中…','scanning percentage appears only in the heading')
    assert.equal(await page.locator('.scan-ring').count(), 0, 'no outer scan circle')
    assert.equal(await page.locator('.scan-debris-flight').count(), 8, 'a bounded continuous debris pool')
    assert.equal(await page.locator('.home-mascot .meal').count(), 0, 'scanning must not simulate deletion or swallowing')
    const falling = await page.locator('.scan-debris-flight').first().evaluate(el => {
      const animation = el.getAnimations()[0]
      animation.pause(); animation.currentTime = 300
      const before = new DOMMatrixReadOnly(getComputedStyle(el).transform).m42
      animation.currentTime = 700
      const after = new DOMMatrixReadOnly(getComputedStyle(el).transform).m42
      const result = { downward: after > before, infinite: animation.effect.getTiming().iterations === Infinity }
      animation.play()
      return result
    })
    assert.equal(falling.downward, true, 'trash falls downward')
    assert.equal(falling.infinite, true, 'trash keeps falling throughout scanning')
    await page.screenshot({ path: path.join(output, 'scanning-debris-1180.png'), fullPage: true })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForFunction(() => document.querySelectorAll('.scan-debris-flight').length === 0)
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.waitForFunction(() => document.querySelectorAll('.scan-debris-flight').length === 8)
    await page.evaluate(()=>window.layoutFixture.finishScan())
    await page.getByRole('button',{name:'一键清理',exact:true}).waitFor()
    assert.equal(await page.locator('.scan-debris-flight').count(), 0, 'debris stops with the scan')
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ passed: true, widths: [768, 960, 1180, 1440], checks: ['viewport-height daily layout at 600, 720, 900 and 1080px', 'stale scan layout and rescan', 'expanded inspection accessible on short windows', 'full long names, versions, descriptions and paths', 'no desktop horizontal scrolling', 'no overlaps', 'app filtering', 'duplicate retention selection', 'directory navigation', 'advice actions', 'safe large-file removal', 'scroll reset from apps and search', 'all guide targets'], output }))
  } finally { await browser.close(); await server.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
