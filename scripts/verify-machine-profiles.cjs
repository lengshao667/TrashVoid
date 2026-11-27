const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { performance } = require('node:perf_hooks')
const { virtualFs, loadScanner } = require('./fixtures/capacity-virtual-fs.cjs')
const { explainFile } = require('../electron/file-explainer')
const { fileActionPolicy } = require('../electron/file-action-policy')
const { createAiService } = require('./fixtures/legacy-ai-service.cjs')

async function main() {
  const output = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-machine-profiles-'))
  const results = []
  async function check(name, action) {
    const start = performance.now()
    try { const metrics=await action(); results.push({ name, passed:true, elapsedMs:Math.round(performance.now()-start), ...metrics }) }
    catch(error) { results.push({name,passed:false,error:error.message}) }
  }
  async function scan(options, mutate) {
    const fixture=virtualFs({files:1000,...options})
    if(mutate) mutate(fixture.filesystem,fixture.root)
    return loadScanner(null,fixture.filesystem).scanCapacity(fixture.root,{describeRows:false})
  }
  await check('普通电脑：容量和文件数准确',async()=>{
    const result=await scan(); assert.equal(result.files,1000); assert.equal(result.bytes,1024000); assert.equal(result.partial,false)
    return {files:result.files,bytes:result.bytes}
  })
  await check('低权限：打不开的目录不被当成零占用',async()=>{
    const result=await scan({denied:true}); assert.equal(result.files,990); assert.equal(result.unreadable,1); assert.equal(result.partial,true)
    return {files:result.files,unreadable:result.unreadable,partial:result.partial}
  })
  await check('文件变化：扫描期间消失的文件明确计为未读到',async()=>{
    const result=await scan({},filesystem=>{
      const original=filesystem.lstat
      filesystem.lstat=target=>path.basename(target)==='f0.bin' ? Promise.reject(Object.assign(Error('fixture vanished'),{code:'ENOENT'})) : original(target)
    }); assert.equal(result.files,999); assert.equal(result.unreadable,1); assert.equal(result.partial,true)
    return {files:result.files,unreadable:result.unreadable}
  })
  await check('移动磁盘断开：不能宣称扫描完整',async()=>{
    const result=await scan({},(filesystem,root)=>{
      const original=filesystem.opendir
      filesystem.opendir=target=>target===root ? original(target) : Promise.reject(Object.assign(Error('fixture disconnected'),{code:'ENODEV'}))
    }); assert.equal(result.files,0); assert.ok(result.unreadable>0); assert.equal(result.partial,true)
    return {unreadable:result.unreadable,partial:result.partial}
  })
  await check('慢磁盘：仍可停止并保留部分结果',async()=>{
    const fixture=virtualFs({files:10000,delayMs:25}), controller=new AbortController()
    let ticks=0; const heartbeat=setInterval(()=>ticks++,10), timer=setTimeout(()=>controller.abort(),70), started=performance.now()
    try {
      const result=await loadScanner(null,fixture.filesystem).scanCapacity(fixture.root,{signal:controller.signal,describeRows:false})
      const elapsedMs=Math.round(performance.now()-started)
      assert.equal(result.cancelled,true); assert.equal(result.partial,true); assert.ok(ticks>=2); assert.ok(elapsedMs<3000)
      return {elapsedMs,ticks,files:result.files,cancelled:result.cancelled}
    } finally {clearInterval(heartbeat);clearTimeout(timer)}
  })
  const samples=[
    ['办公电脑：密码文件必须保留','C:\\Users\\测试用户\\Documents\\passwords.kdbx',undefined],
    ['游戏电脑：存档即使名带 cache 也不能清理','D:\\Games\\Hogwarts Legacy\\SaveGames\\shadercache.sav','game-save'],
    ['开发电脑：项目依赖不能当作普通垃圾','D:\\Projects\\demo\\node_modules\\dependency\\index.js','development-dependency'],
    ['系统目录：鼠标指针文件正确保护','C:\\Windows\\Cursors\\aero_arrow.cur','system-data'],
    ['第三方应用：装在 Windows 下也不等同系统文件','C:\\Windows\\WeMeet\\3.28.2.407\\WeMeet.exe',undefined]
  ]
  for(const [name,target,expectedKind] of samples) await check(name,async()=>{
    const explanation=explainFile({path:target,name:path.win32.basename(target),type:'file'})
    const decision=fileActionPolicy({path:target,roleKind:explanation.kind,bytes:1024},{apps:[],exclusions:[]})
    if(expectedKind) assert.equal(explanation.kind,expectedKind)
    assert.equal(decision.canDelete,false)
    if(target.includes('WeMeet')) assert.notEqual(decision.contentKind,'system')
    return {kind:explanation.kind,contentKind:decision.contentKind,canDelete:decision.canDelete}
  })
  for(const [name,behavior] of [['AI 断网：明确失败且不影响本地识别','offline'],['AI 超时：释放请求，允许重试','timeout']]) await check(name,async()=>{
    let calls=0
    const service=createAiService({directory:path.join(output,behavior),encryption:{isEncryptionAvailable:()=>false},analysisTimeoutMs:300,
      request:async(_config,_secret,_body,_mode,signal)=>{
        calls++
        if(behavior==='offline') throw Object.assign(Error('fixture network disconnected'),{code:'ECONNREFUSED'})
        return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
      }})
    await service.save({enabled:true,provider:'compatible',baseUrl:'http://127.0.0.1:1',model:'fixture-only',searchProvider:'none'})
    for(let attempt=0;attempt<2;attempt++) await assert.rejects(service.analyze('C:\\FixtureOnly\\unknown.xyz'),error=>behavior==='offline' ? error.code==='ECONNREFUSED' : error.code==='AI_REQUEST_TIMEOUT')
    assert.equal(calls,2)
    const local=explainFile({path:'C:\\Windows\\Cursors',type:'folder'})
    assert.equal(local.kind,'system-data')
    return {calls,localAvailable:true,noRealNetwork:true}
  })
  const report={passed:results.every(result=>result.passed),simulationOnly:true,realMachineCompatibilityNotEstablished:true,results,output}
  await fs.writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2))
  console.log(JSON.stringify(report))
  if(!report.passed) process.exitCode=1
}
main().catch(error=>{console.error(error);process.exitCode=1})
