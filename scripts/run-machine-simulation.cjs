const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { createHash } = require('node:crypto')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const root=path.resolve(__dirname,'..')
const bin=(name,filename)=>path.join(path.dirname(require.resolve(name+'/package.json')),filename)

async function sourceSnapshot() {
  const hash=createHash('sha256')
  async function walk(relative) {
    for(const entry of (await fs.readdir(path.join(root,relative),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))) {
      const next=path.join(relative,entry.name)
      if(entry.isDirectory()) await walk(next)
      else if(entry.isFile()) {hash.update(next);hash.update(await fs.readFile(path.join(root,next)))}
    }
  }
  await walk('electron');await walk('src')
  for(const file of ['package.json','vite.config.js']) hash.update(await fs.readFile(path.join(root,file)))
  return hash.digest('hex')
}
async function main() {
  const retryFile=process.argv[2] && path.resolve(process.argv[2])
  if(retryFile && (path.basename(retryFile)!=='report.json' || !path.basename(path.dirname(retryFile)).startsWith('tv-machine-simulation-') || path.dirname(path.dirname(retryFile))!==os.tmpdir())) throw Error('Retry requires a report from this isolated test runner')
  const previous=retryFile ? JSON.parse(await fs.readFile(retryFile,'utf8')) : null
  const output=previous ? path.dirname(retryFile) : await fs.mkdtemp(path.join(os.tmpdir(),'tv-machine-simulation-'))
  const snapshot=await sourceSnapshot()
  if(previous && previous.sourceAfter!==snapshot) throw Error('Product source changed; run a fresh matrix rather than retrying only failures')
  const report=previous || {startedAt:new Date().toISOString(),output,sourceBefore:snapshot,host:{platform:process.platform,arch:process.arch,node:process.version,
    osRelease:os.release(),totalMemoryGb:Math.round(os.totalmem()/1024**3)},passed:false,steps:[],limitations:[
    '模拟目录、故障和限内存进程不等于真实不同电脑。','未验证其他 Windows 版本、ARM 处理器、整机低内存、杀毒软件和真实机械硬盘。',
    '只使用测试文件、模拟服务和隔离 userData；未卸载用户应用或调用收费 AI。']}
  console.log('测试输出：'+output)
  const steps=[
    ['backend',['--test','--test-concurrency=1','--test-reporter=spec','electron/**/*.test.js'],180000],
    ['machine-profiles',['scripts/verify-machine-profiles.cjs'],30000],
    ['build',[bin('vite','bin/vite.js'),'build'],120000],
    ...['verify-drive-state','verify-readable-lists','verify-cleanup-confirmation','verify-search-groups','verify-result-layout','verify-uninstall-flow']
      .map(name=>[name,['scripts/'+name+'.cjs'],180000]),
    ['native-uninstall-recovery',['scripts/verify-native-uninstall.cjs'],180000],
    ['desktop-ipc',['scripts/verify-uninstall-ipc.cjs','--production'],180000],
    ['million-file-worker',['--expose-gc','scripts/benchmark-capacity.cjs','--worker'],300000],
    ['limited-heap-worker',['--max-old-space-size=256','--expose-gc','scripts/benchmark-capacity.cjs','--worker'],180000,{TV_BENCH_COUNTS:'100000,500000'}]
  ]
  if(previous) {report.retryCount=(report.retryCount||0)+1;report.retryStartedAt=new Date().toISOString()}
  let buildPassed=previous?.steps.some(step=>step.name==='build'&&step.passed) || false
  const selected=previous ? steps.filter(([name])=>previous.steps.some(step=>step.name===name&&!step.passed)) : steps
  for(const [name,args,timeoutMs,extraEnv] of selected) {
    if(name==='desktop-ipc'&&!buildPassed) {report.steps.push({name,skipped:true,reason:'生产构建未通过，避免测试旧界面。'});continue}
    const log=path.join(output,name+(previous?'-retry-'+report.retryCount:'')+'.log'), started=Date.now()
    console.log('开始：'+name)
    const handle=await fs.open(log,'wx'), env={...process.env,...extraEnv};delete env.ELECTRON_RUN_AS_NODE
    const child=spawn(process.execPath,args,{cwd:root,env,windowsHide:true,stdio:['ignore',handle.fd,handle.fd]})
    let timedOut=false,spawnError
    const timer=setTimeout(()=>{
      timedOut=true
      if(process.platform==='win32'&&child.pid) spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'}).on('error',()=>child.kill())
      else child.kill()
    },timeoutMs)
    child.on('error',error=>{spawnError=error.message})
    let exitCode
    try {[exitCode]=await once(child,'close')} finally {clearTimeout(timer);await handle.close()}
    const text=await fs.readFile(log,'utf8'), json=[]
    for(const line of text.split(/\r?\n/)) {try {if(line.startsWith('{')) json.push(JSON.parse(line))} catch {}}
    const step={name,passed:exitCode===0&&!timedOut&&!spawnError,exitCode,timedOut,elapsedMs:Date.now()-started,log,json}
    if(spawnError)step.error=spawnError
    if(!step.passed)step.failureTail=text.slice(-2500)
    const oldIndex=report.steps.findIndex(old=>old.name===name)
    if(previous && oldIndex>=0) {step.previousAttempts=[report.steps[oldIndex]];report.steps[oldIndex]=step}
    else report.steps.push(step)
    if(name==='build')buildPassed=step.passed
    await fs.writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2))
    console.log((step.passed?'通过：':'未通过：')+name+'（'+step.elapsedMs+' ms）')
    if(!step.passed)console.log(step.failureTail||step.error)
  }
  report.sourceAfter=await sourceSnapshot();report.sourceChangedDuringRun=report.sourceAfter!==report.sourceBefore
  report.completedAt=new Date().toISOString();report.passed=!report.sourceChangedDuringRun&&report.steps.every(step=>step.passed)
  await fs.writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2))
  console.log(JSON.stringify({passed:report.passed,steps:report.steps.map(({name,passed,skipped})=>({name,passed,skipped})),sourceChangedDuringRun:report.sourceChangedDuringRun,output}))
  if(!report.passed)process.exitCode=1
}
main().catch(error=>{console.error(error);process.exitCode=1})
