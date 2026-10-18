const test=require('node:test')
const assert=require('node:assert/strict')
test('Storage tips explain terms, keep safety limits and preserve existing topics',async()=>{
  const {storageTipGroups,storageTipsCheckedAt}=await import('../src/data/storage-tips.mjs')
  const tips=storageTipGroups.flatMap(group=>group.items),byId=Object.fromEntries(tips.map(tip=>[tip.id,tip]))
  assert.equal(storageTipsCheckedAt,'2026-10-13')
  assert.deepEqual([...tips].sort((a,b)=>a.order-b.order).map(tip=>tip.id),['windows-update-cleanup','restore-point-limit','move-personal-folders','wechat-move','new-content','merge-partitions'])
  for(const tip of tips){
    assert.equal(tip.steps.length,3)
    assert.ok(tip.steps.every(step=>step.length<130))
    assert.ok(tip.summary&&tip.note&&tip.audience)
    assert.ok(tip.tutorials.every(link=>new URL(link.url).protocol==='https:'))
  }
  const merge=byId['merge-partitions']
  assert.match(merge.explanation,/不同区域.*分区.*没划给任何盘.*扩展卷.*增加容量/)
  assert.match(merge.example,/\[C 盘\]\[未分配\].*\[C 盘\]\[D 盘\]\[未分配\]/)
  assert.match(merge.note,/剩余空间.*不等于.*不要删分区或格式化.*两块实体硬盘/)
  assert.match(merge.steps[0],/备份/)
  assert.match(byId['restore-point-limit'].explanation,/不是照片、聊天记录等个人文件的备份/)
  assert.match(byId['restore-point-limit'].note,/不能再回到.*保留.*系统保护/)
  assert.match(byId['new-content'].note,/不是搬走旧文件/)
  const wechat=byId['wechat-move']
  assert.match(wechat.steps[0],/备份.*存储位置.*文件管理.*实际界面/)
  assert.match(wechat.steps[1],/D\/E 盘.*微信提示.*不要强行关闭/)
  assert.match(wechat.steps[2],/检查旧消息.*确认.*没确认前不要删/)
  assert.match(wechat.note,/暂未找到.*腾讯官方教程.*不是移盘教程.*没有搬移旧文件.*不要直接剪切或覆盖.*保留原文件/)
  assert.equal(wechat.tutorials[0].url,'https://kf.qq.com/product/weixin.html')
  assert.equal(wechat.tutorials[0].kind,'help')
  assert.match(wechat.tutorials[0].label,/腾讯.*非移盘教程/)
  assert.ok(!wechat.tutorials.some(link=>link.label.includes('换电脑')||link.url.includes('190425ZFBzqa')))
  assert.match(byId['move-personal-folders'].note,/OneDrive.*没看到.*先停下/)
})

test('Windows old update cleanup stays separate from deleting the previous OS and uses only system tools',async()=>{
  const {storageTipGroups}=await import('../src/data/storage-tips.mjs')
  const tip=storageTipGroups.flatMap(group=>group.items).find(item=>item.id==='windows-update-cleanup')
  assert.match(tip.explanation,/被新更新替换.*不是卸载当前更新.*以前的 Windows 安装.*升级前的旧系统.*不是一回事/)
  assert.match(tip.steps[0],/更新已完成.*运行正常.*设置 → 系统 → 存储 → 临时文件/)
  assert.match(tip.steps[1],/取消其他选项.*只勾选.*删除文件.*磁盘清理.*清理系统文件/)
  assert.match(tip.steps[2],/先检查 Windows.old.*要保留的文件.*确认不需要回到旧系统.*再考虑/)
  assert.match(tip.note,/不能再用.*回退.*不能撤销/)
  assert.match(tip.note,/不要勾选.*下载.*回收站.*不要手动删除.*Windows.old.*WinSxS.*Installer/)
  assert.match(tip.note,/以 Windows 显示为准.*没有这些选项.*不必强行删除/)
  assert.ok(!JSON.stringify(tip).includes('ResetBase'))
  assert.equal(tip.tutorials.length,2)
})

test('Tip links belong to the software or system provider, not computer brands or community authors',async()=>{
  const {storageTipGroups}=await import('../src/data/storage-tips.mjs')
  const providers={
    'windows-update-cleanup':['support.microsoft.com','learn.microsoft.com'],
    'new-content':['support.google.com','support.microsoft.com'],
    'move-personal-folders':['support.microsoft.com','learn.microsoft.com'],
    'wechat-move':['kf.qq.com'],
    'restore-point-limit':['support.microsoft.com'],
    'merge-partitions':['learn.microsoft.com']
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
