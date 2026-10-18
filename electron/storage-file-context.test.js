const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { gzipSync } = require('node:zlib')
const { explainFile } = require('./file-explainer')
const { inspectRecognition } = require('./recognition-engine')
const { createFileInspector } = require('./file-inspector')
const { publicFeatures } = require('./ai-features')
const { createAiService } = require('./ai-explainer')
const { fileActionPolicy } = require('./file-action-policy')
const { canOfferLargeDeletion } = require('./large-file-manager')
const { buildSpaceAdvice, publicSpaceAdvice } = require('./space-advisor')
const { runtimeManifest, gzipPrefix } = require('./storage-context-evidence')
const { pe } = require('../scripts/fixtures/signatures.cjs')
const MB = 1024 ** 2

function tarManifest(manifest, name='codex-primary-runtime/runtime.json') {
  const body = Buffer.from(JSON.stringify(manifest)), header = Buffer.alloc(512)
  header.write(name,0); header.write(body.length.toString(8).padStart(11,'0')+'\0',124)
  header.fill(32,148,156);header[156]=48;header.write('ustar\0',257)
  const sum=[...header].reduce((a,b)=>a+b,0)
  header.write(sum.toString(8).padStart(6,'0')+'\0 ',148)
  return Buffer.concat([header,body,Buffer.alloc(Math.ceil(body.length/512)*512-body.length),Buffer.alloc(1024)])
}
function qcow() {
  const header=Buffer.alloc(128);header.writeUInt32BE(0x514649fb,0);header.writeUInt32BE(3,4)
  header.writeUInt32BE(16,20);header.writeBigUInt64BE(8n*1024n**3n,24)
  return header
}
async function fixture(t) {
  const root=await fs.mkdtemp(path.join(process.cwd(),'.trashvoid-storage-role-'))
  t.after(()=>{
    if(path.dirname(path.resolve(root))!==path.resolve(process.cwd())||!path.basename(root).startsWith('.trashvoid-storage-role-'))throw Error('Unsafe fixture cleanup path')
    return fs.rm(root,{recursive:true,force:true})
  })
  return root
}

test('Directory families identify actual storage roles on any drive/user and keep private device names out of public features',()=>{
  for(const root of ['C:\\Users\\qsrgu\\.android\\avd\\Pixel_7.avd','D:/Users/other/.android/avd/Pixel_8.avd','E:\\AndroidMachines\\private-project-SECRET.avd']){
    const sd=path.win32.join(root,'sdcard.img'),data=path.win32.join(root,'userdata-qemu.img.qcow2')
    assert.match(explainFile({path:sd,type:'file'}).what,/模拟器.*虚拟存储卡/)
    assert.match(explainFile({path:data,type:'file'}).what,/模拟器.*数据盘.*应用.*设置.*记录数据盘的修改/)
    assert.doesNotMatch(JSON.stringify(publicFeatures(sd,{type:'file'})),/qsrgu|other|private-project|SECRET|[CDE]:\\/)
    for(const target of [sd,data]){
      const stale={path:target,bytes:512*MB,mtimeMs:1,roleKind:'disk-image',preserve:false}
      assert.equal(fileActionPolicy(stale,{apps:[],exclusions:[]}).canDelete,false)
      assert.equal(canOfferLargeDeletion(stale,[],[]),false)
    }
  }
  assert.equal(explainFile({path:'D:\\Downloads\\sdcard.img'}).kind,'disk-image','a filename alone does not prove an Android device')
  assert.equal(explainFile({path:'D:\\.ssh\\.android\\avd\\Pixel_7.avd\\sdcard.img'}).kind,'security-data')
  assert.equal(explainFile({path:'C:\\Windows\\Installer\\.android\\avd\\Pixel_7.avd\\sdcard.img'}).kind,'system-data')
  assert.notEqual(explainFile({path:'D:\\.android\\avd\\Pixel_7.avd\\sdcard.img',type:'folder'}).kind,'development-data')
  for(const extension of ['vmdk','vdi','qcow2','vhd','vhdx','avhdx'])assert.equal(fileActionPolicy({path:'D:\\VM\\disk.'+extension,bytes:MB,mtimeMs:1},{apps:[],exclusions:[]}).canDelete,false)
})

test('Verified AVD config reaches local inspector, AI and cleanup consistently without reading or uploading user files',async t=>{
  const root=await fixture(t),dir=path.join(root,'.android','avd','private-device-SECRET.avd')
  await fs.mkdir(dir,{recursive:true})
  await fs.writeFile(path.join(dir,'config.ini'),'image.sysdir.1=system-images\\android-34\\google_apis_playstore\\x86_64\\\nhw.sdCard=yes\navd.ini.displayname=Private-Name-SECRET\nprivate.key=DO-NOT-EXPOSE\n')
  const sd=path.join(dir,'sdcard.img'),data=path.join(dir,'userdata-qemu.img.qcow2')
  await fs.writeFile(sd,Buffer.alloc(128));await fs.writeFile(data,qcow())
  const inspector=createFileInspector({listRegisteredApps:async()=>[],trashItem:()=>assert.fail('No real trash')})
  const {corePurpose,coreAdvice}=await import('../src/utils/core-explanation.mjs')
  const ai=createAiService({directory:path.join(root,'settings'),encryption:{isEncryptionAvailable:()=>false},request:()=>assert.fail('Known local role must not call model'),search:()=>assert.fail('Known local role must not call web')})
  await ai.save({enabled:true,provider:'compatible',baseUrl:'http://127.0.0.1:11434/v1',model:'test',searchProvider:'none'})
  for(const target of [sd,data]){
    const local=await inspector.inspect(target,1),features=await ai.preview(target),answer=await ai.analyze(target)
    assert.equal(local.owner,'Android Emulator');assert.equal(local.canDelete,false)
    assert.equal(features.recognitionTier,'verified-context');assert.equal(features.localDescription,local.what)
    assert.equal(corePurpose(local.what),local.what)
    assert.match(coreAdvice(local),/^不能直接清理.*(?:数据|资料)/)
    assert.doesNotMatch(coreAdvice(local),/通过|管理功能|请先备份/)
    assert.equal(answer.text,local.what);assert.equal(answer.search.status,'not-needed')
    assert.doesNotMatch(JSON.stringify(features),/SECRET|DO-NOT-EXPOSE|private-device|private\.key|[A-Z]:\\/i)
    await assert.rejects(inspector.trash(local.id,1))
    const advice=publicSpaceAdvice(buildSpaceAdvice({candidates:[{id:target,name:path.basename(target),path:target,bytes:512*MB,mtimeMs:1}]}))
    assert.ok(!advice.groups.some(group=>group.items.some(item=>item.path===target)))
  }
  assert.equal((await inspectRecognition(data)).signature.formatKind,'virtual-disk')
  await fs.writeFile(sd,pe())
  const conflicting=await inspector.inspect(sd,1)
  assert.match(conflicting.what,/文件头.*类型不一致.*尚未确认/)
  assert.equal(conflicting.canDelete,false)
})

test('A bounded runtime manifest improves installer identity without proving download completion or leaking manifest values',async t=>{
  const root=await fixture(t),dir=path.join(root,'.cache','codex-runtimes','codex-runtime-install-private-SECRET')
  await fs.mkdir(dir,{recursive:true})
  const target=path.join(dir,'node-runtime.tar.gz')
  const manifest={bundleFormatVersion:2,nodeVersion:'v24.0.0',pythonVersion:'3.12.0',bundledPlugins:['plugins/openai-primary-runtime'],privateKey:'DO-NOT-EXPOSE'}
  const tar=tarManifest(manifest)
  await fs.writeFile(target,gzipSync(tar))
  const inspector=createFileInspector({listRegisteredApps:async()=>[]})
  const item=await inspector.inspect(target,1)
  assert.match(item.what,/Codex.*工具运行环境安装包.*Node\.js.*Python.*配套工具/)
  assert.match(item.impact,/安装已完成.*已经解压.*未验证整个下载包是否完整/)
  assert.equal(item.canDelete,false)
  const recognized=await inspectRecognition(target)
  const features=publicFeatures(target,{type:'file',...recognized,resolvedExplanation:recognized.explanation})
  assert.doesNotMatch(JSON.stringify(features),/SECRET|DO-NOT-EXPOSE|privateKey|private-/)
  assert.equal(features.recognitionTier,'verified-context')
  const {corePurpose,coreAdvice}=await import('../src/utils/core-explanation.mjs')
  assert.equal(corePurpose(item.what),item.what);assert.match(coreAdvice(item),/^暂不建议清理.*下载或安装.*仍需确认/)
  const ai=createAiService({directory:path.join(root,'ai-settings'),encryption:{isEncryptionAvailable:()=>false},
    request:()=>assert.fail('Known package metadata must not require a model call'),search:()=>assert.fail('Known package metadata must not require search')})
  await ai.save({enabled:true,provider:'compatible',baseUrl:'http://127.0.0.1:11434/v1',model:'test',searchProvider:'none'})
  assert.equal((await ai.analyze(target)).text,item.what)
  const malformed=Buffer.from(tar);malformed[0]=1
  assert.equal(runtimeManifest(malformed),null)
  assert.equal(runtimeManifest(tarManifest({nodeVersion:'v24.0.0'})),null)
  await fs.writeFile(target,gzipSync(Buffer.alloc(4*1024*1024,65)))
  assert.equal((await gzipPrefix(target)).length,32768,'decompression cannot expand past the metadata budget')
  const fallback=await inspector.inspect(target,1)
  assert.notEqual(fallback.recognitionTier,'verified-context')
  assert.equal(fallback.canDelete,false)
  assert.match(fallback.what,/Codex.*安装压缩包/)
})
