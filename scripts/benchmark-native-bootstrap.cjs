const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict')
const Module = require('node:module'), { spawn } = require('node:child_process'), { createHash } = require('node:crypto')
// Isolated experiment only: compare identical source with temporary native helpers.
// The candidate is never installed or used for user data.
const repo = path.resolve(__dirname, '../electron')
const { indexReader, openIndex } = require(path.join(repo, 'unified-index-store'))
const scanName = path.join(repo, 'unified-index-scan.js'), nativeName = path.join(repo, 'native-index-scan.js')
function load(filename, source, overrides = {}) {
  const instance = new Module(filename, module), original = Module.createRequire(filename)
  instance.filename = filename; instance.paths = Module._nodeModulePaths(repo)
  instance.require = id => Object.hasOwn(overrides, id) ? overrides[id] : original(id)
  instance._compile(source, filename); return instance.exports
}
async function compileExecutable(source, wrapper, executable) {
  await fs.writeFile(wrapper, "using System; using System.Text; public static class TvLabEntry { public static void Main() { Console.InputEncoding = new UTF8Encoding(false); Console.OutputEncoding = new UTF8Encoding(false); TvNativeIndexReader.Serve(); } }")
  const csc = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
  await new Promise((resolve, reject) => {
    const child = spawn(csc, ['/nologo','/target:exe',`/out:${executable}`,'/reference:System.Runtime.Serialization.dll',source,wrapper], { windowsHide: true, stdio: ['ignore','pipe','pipe'] })
    let error=''; child.stdout.on('data', value => { error += value }); child.stderr.on('data', value => { error += value })
    child.on('error', reject); child.on('close', code => code === 0 ? resolve() : reject(Error(error)))
  })
}
async function main() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-native-full-lab-')), root = path.join(base, 'fixtures'), executable = path.join(base, 'helper.exe')
  try {
    await fs.mkdir(root)
    for (let start=0;start<4000;start+=20) {
      const dir=path.join(root,`folder-${start}`); await fs.mkdir(dir)
      await Promise.all(Array.from({length:20},(_,i)=>fs.writeFile(path.join(dir,`样本-${start+i}.tmp`),'fixture')))
    }
    await fs.link(path.join(root,'folder-0','样本-0.tmp'),path.join(root,'hardlink.tmp'))
    const outside = path.join(base, 'outside'), ignored = path.join(root, 'excluded')
    await fs.mkdir(outside); await fs.mkdir(ignored)
    await fs.writeFile(path.join(outside, 'must-not-read.txt'), 'outside')
    await fs.writeFile(path.join(ignored, 'must-not-index.txt'), 'excluded')
    await fs.symlink(outside, path.join(root, 'junction'), 'junction')
    await compileExecutable(path.join(repo,'native-index-reader.cs'), path.join(base,'wrapper.cs'), executable)
    const nativeSource=(await fs.readFile(nativeName,'utf8')).replace(/\r\n/g,'\n'), scanSource=(await fs.readFile(scanName,'utf8')).replace(/\r\n/g,'\n')
    const noAssembly = { ...fs, readFile: (filename, ...args) => path.basename(filename) === 'native-index-precompiled.json'
      ? Promise.reject(Object.assign(Error('benchmark source-only mode'), { code: 'ENOENT' })) : fs.readFile(filename, ...args) }
    const baseline=load(scanName,scanSource,{'./native-index-scan':load(nativeName,nativeSource,{'node:fs/promises':noAssembly})}).buildIndex
    const spawnLine="const { spawn } = require('node:child_process')"
    const inputLine="child.stdin.write((ready ? '' : sourcePayload(source, assembly)) + JSON.stringify({ root, concurrency: Math.min(8, concurrency), profiling }) + '\\n')"
    assert.ok(nativeSource.includes(spawnLine)); assert.ok(nativeSource.includes(inputLine))
    const directCode=nativeSource.replace(spawnLine, `const { spawn: spawnReal } = require('node:child_process'); const spawn = (_exe, _args, options) => spawnReal(${JSON.stringify(executable)}, [], options)`)
      .replace(inputLine, "child.stdin.write(JSON.stringify({ root, concurrency: Math.min(8, concurrency), profiling }) + '\\n')")
    const direct=load(scanName,scanSource,{'./native-index-scan':load(nativeName,directCode)}).buildIndex
    const engines={ source: baseline, compiled: require(scanName).buildIndex, direct }, runs=[]; let digest
    for(const mode of ['source','compiled','direct','direct','compiled','source','source','direct','compiled']){
      const index=path.join(base,`run-${runs.length}.sqlite`), started=performance.now()
      const state=await engines[mode](root,index,{profiling:true,excludedRoots:[ignored]})
      const totalMs = Math.round(performance.now()-started)
      assert.equal(state.files,4001);assert.equal(state.partial,false);assert.equal(state.scanMethod,'windows-native-metadata-stream');assert.equal(state.linksSkipped,1)
      const reader=indexReader(index)
      try {
        const rows=[...reader.files()].map(v=>JSON.stringify([v.path,v.bytes,v.mtimeNs,v.ctimeNs,v.birthtimeNs,v.fileIdentity,v.links])).sort()
        const db = openIndex(index)
        let directories
        try { directories = db.prepare('SELECT id,parent,path,CAST(mtime AS TEXT) AS mtime,CAST(ctime AS TEXT) AS ctime,CAST(birth AS TEXT) AS birth,dev,hex(ino) AS ino FROM folders').all() }
        finally { db.close() }
        const paths = new Map(directories.map(row => [row.id, row.path]))
        const folders = directories.map(row => JSON.stringify([row.path, row.parent == null ? null : paths.get(row.parent), row.mtime, row.ctime, row.birth, row.dev, row.ino])).sort()
        assert.equal(folders.length, 201)
        const hash=createHash('sha256').update(JSON.stringify([rows,folders])).digest('hex');digest ||= hash;assert.equal(hash,digest)
      } finally {reader.close()}
      runs.push({mode,totalMs,timings:state.timings})
    }
    assert.equal(await fs.readFile(path.join(outside, 'must-not-read.txt'), 'utf8'), 'outside')
    assert.equal(await fs.readFile(path.join(ignored, 'must-not-index.txt'), 'utf8'), 'excluded')
    console.log(JSON.stringify({passed:true,isolatedFiles:4001,warmFilesystemCache:true,identicalFileAndDirectoryRecords:true,excludedDirectoryAndJunctionVerified:true,runs,fixtureRemoved:true}))
  } finally { assert.equal(path.dirname(base),os.tmpdir());assert.ok(path.basename(base).startsWith('tv-native-full-lab-'));await fs.rm(base,{recursive:true,force:true}) }
}
main().catch(error=>{console.error(error);process.exitCode=1})
