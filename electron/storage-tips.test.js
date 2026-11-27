const test=require('node:test')
const assert=require('node:assert/strict')
test('Storage tips organize into boards, explain terms, keep safety limits and include new topics',async()=>{
  const {storageTipGroups,storageTipsCheckedAt}=await import('../src/data/storage-tips.mjs')
  const tips=storageTipGroups.flatMap(group=>group.items),byId=Object.fromEntries(tips.map(tip=>[tip.id,tip]))
  assert.equal(storageTipsCheckedAt,'2026-11-27')
  assert.deepEqual(storageTipGroups.map(group=>group.id),['windows','software','steam'])
  assert.ok(storageTipGroups.every(group=>group.title&&group.subtitle&&group.items.length>=2))
  assert.deepEqual([...tips].sort((a,b)=>a.order-b.order).map(tip=>tip.id),[
    'windows-update-cleanup',
    'restore-point-limit',
    'move-personal-folders',
    'windows-default-save',
    'move-store-apps',
    'onedrive-files-on-demand',
    'disable-hibernation',
    'delivery-optimization',
    'old-driver-packages',
    'merge-partitions',
    'wechat-move',
    'new-content',
    'steam-move-games',
    'steam-leftover-cleanup',
    'steam-workshop-cleanup'
  ])
  for(const tip of tips){
    assert.equal(tip.steps.length,3)
    assert.ok(tip.steps.every(step=>step.length<130))
    assert.ok(tip.summary&&tip.note&&tip.audience)
    assert.ok(tip.tutorials.every(link=>new URL(link.url).protocol==='https:'))
  }
  const merge=byId['merge-partitions']
  assert.match(merge.explanation,/未分配.*还没划给任何盘.*扩展卷.*加给 C 盘/)
  assert.match(merge.example,/\[C 盘\]\[未分配\].*\[C 盘\]\[D 盘\]\[未分配\]/)
  assert.match(merge.note,/剩余空间.*不等于.*同一块硬盘.*别删分区或格式化/)
  assert.match(merge.steps[0],/备份/)
  assert.match(byId['restore-point-limit'].explanation,/照片和聊天记录要另外备份/)
  assert.match(byId['restore-point-limit'].note,/旧还原点.*会被删.*保留系统保护/)
  assert.match(byId['new-content'].note,/已经下载的文件不会搬/)
  const wechat=byId['wechat-move']
  assert.match(wechat.title,/微信.*QQ/)
  assert.match(wechat.steps[0],/备份.*存储位置.*文件管理.*QQ.*实际界面/)
  assert.match(wechat.steps[1],/D\/E 盘.*微信提示.*不要强行关闭/)
  assert.match(wechat.steps[2],/检查旧消息.*确认.*没确认前不要删/)
  assert.match(wechat.note,/只改位置不会腾出空间.*确认旧聊天和附件能打开.*别直接剪切或覆盖/)
  assert.equal(wechat.tutorials[0].url,'https://kf.qq.com/product/weixin.html')
  assert.equal(wechat.tutorials[0].kind,'help')
  assert.match(wechat.tutorials[0].label,/腾讯.*非移盘教程/)
  assert.equal(wechat.tutorials[1].url,'https://kf.qq.com/product/QQ.html')
  assert.ok(!wechat.tutorials.some(link=>link.label.includes('换电脑')||link.url.includes('190425ZFBzqa')))
  assert.match(byId['move-personal-folders'].note,/OneDrive.*找不到.*先停下/)
  assert.match(byId['windows-default-save'].steps[0],/设置 → 系统 → 存储 → 高级存储设置 → 保存新内容的地方/)
  assert.match(byId['windows-default-save'].note,/不会自动搬走/)
  assert.match(byId['move-store-apps'].steps[0],/设置 → 应用 → 已安装的应用/)
  assert.match(byId['move-store-apps'].note,/没有“移动”按钮/)
  assert.match(byId['onedrive-files-on-demand'].steps[2],/释放空间/)
  assert.match(byId['onedrive-files-on-demand'].note,/联网.*绿色对勾/)
  assert.match(byId['disable-hibernation'].steps[1],/powercfg \/h off/)
  assert.match(byId['disable-hibernation'].steps[2],/powercfg \/h on/)
  assert.match(byId['disable-hibernation'].note,/快速启动/)
  assert.match(byId['delivery-optimization'].steps[0],/设置 → Windows 更新 → 高级选项 → 传递优化/)
  assert.match(byId['delivery-optimization'].note,/不影响 Windows 更新/)
  assert.match(byId['old-driver-packages'].steps[2],/设备驱动程序包.*确定 → 删除文件/)
  assert.match(byId['old-driver-packages'].note,/DriverStore/)
  assert.ok(!JSON.stringify(byId['old-driver-packages']).toLowerCase().includes('pnputil'))
  assert.match(byId['steam-move-games'].steps[0],/Steam → 设置 → 存储空间/)
  assert.match(byId['steam-leftover-cleanup'].note,/appmanifest_\*\.acf/)
  assert.match(byId['steam-workshop-cleanup'].note,/取消订阅.*重新下载/)
})

test('Windows old update cleanup stays separate from deleting the previous OS and uses only system tools',async()=>{
  const {storageTipGroups}=await import('../src/data/storage-tips.mjs')
  const tip=storageTipGroups.flatMap(group=>group.items).find(item=>item.id==='windows-update-cleanup')
  assert.match(tip.explanation,/Windows 更新清理.*旧更新文件.*以前的 Windows 安装.*升级前的整套系统/)
  assert.match(tip.steps[0],/更新已完成.*运行正常.*设置 → 系统 → 存储 → 临时文件/)
  assert.match(tip.steps[1],/取消其他选项.*只勾选.*删除文件.*磁盘清理.*清理系统文件/)
  assert.match(tip.steps[2],/先检查 Windows.old.*要保留的文件.*确认不需要回到旧系统.*再考虑/)
  assert.match(tip.note,/保留系统回退.*别删.*以前的 Windows 安装/)
  assert.match(tip.note,/别勾选.*下载.*回收站.*别手删.*Windows.old.*WinSxS.*Installer/)
  assert.ok(tip.note.length < 100)
  assert.ok(!JSON.stringify(tip).includes('ResetBase'))
  assert.equal(tip.tutorials.length,2)
})

test('Tip links belong to the software or system provider, not computer brands or community authors',async()=>{
  const {storageTipGroups}=await import('../src/data/storage-tips.mjs')
  const providers={
    'windows-update-cleanup':['support.microsoft.com','learn.microsoft.com'],
    'restore-point-limit':['support.microsoft.com'],
    'move-personal-folders':['support.microsoft.com','learn.microsoft.com'],
    'windows-default-save':['support.microsoft.com'],
    'move-store-apps':['support.microsoft.com'],
    'onedrive-files-on-demand':['support.microsoft.com'],
    'disable-hibernation':['learn.microsoft.com'],
    'delivery-optimization':['support.microsoft.com'],
    'old-driver-packages':['support.microsoft.com','learn.microsoft.com'],
    'merge-partitions':['learn.microsoft.com'],
    'wechat-move':['kf.qq.com'],
    'new-content':['support.google.com','support.microsoft.com'],
    'steam-move-games':['help.steampowered.com'],
    'steam-leftover-cleanup':['help.steampowered.com'],
    'steam-workshop-cleanup':['help.steampowered.com','steamcommunity.com']
  }
  for(const tip of storageTipGroups.flatMap(group=>group.items)){
    assert.ok(providers[tip.id], 'New topics must declare their official provider')
    for(const link of [...tip.tutorials,...(tip.discussion?[tip.discussion]:[])]){
      const url=new URL(link.url)
      assert.equal(url.protocol,'https:')
      assert.ok(providers[tip.id].includes(url.hostname), tip.id+': '+url.hostname)
    }
  }
})
