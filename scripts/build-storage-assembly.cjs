const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path')
const { createHash } = require('node:crypto'), { spawn } = require('node:child_process')
async function main() {
  if (process.platform !== 'win32') throw Error('Windows is required')
  const modulePath = path.resolve(__dirname, '../electron/file-storage-state.js'), target = path.resolve(__dirname, '../electron/storage-probe-precompiled.json')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-storage-assembly-'))
  try {
    const moduleSource = await fs.readFile(modulePath, 'utf8')
    const match = moduleSource.replace(/\r\n/g, '\n').match(/Add-Type -ReferencedAssemblies [^\n]+ -TypeDefinition @'\n([\s\S]*?)\n'@/)
    if (!match) throw Error('Storage helper source was not found')
    const source = match[1], sourceFile = path.join(base, 'probe.cs'), assemblyFile = path.join(base, 'probe.dll')
    await fs.writeFile(sourceFile, source)
    const executable = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const script = "$ErrorActionPreference='Stop';Add-Type -ReferencedAssemblies @('System.dll','System.Core.dll','System.Xml.dll','System.Runtime.Serialization.dll') -Path $env:TV_LAB_SOURCE -OutputAssembly $env:TV_LAB_OUTPUT"
    await new Promise((resolve, reject) => {
      const child = spawn(executable, ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')], { windowsHide: true, env: { ...process.env, TV_LAB_SOURCE: sourceFile, TV_LAB_OUTPUT: assemblyFile }, stdio: ['ignore','ignore','pipe'] })
      let error = ''; child.stderr.on('data', data => { error += data }); child.on('error', reject); child.on('close', code => code === 0 ? resolve() : reject(Error(error)))
    })
    if ((await fs.readFile(modulePath, 'utf8')) !== moduleSource) throw Error('Storage helper source changed during compilation')
    const assembly = await fs.readFile(assemblyFile), hash = bytes => createHash('sha256').update(bytes).digest('hex')
    await fs.writeFile(target, JSON.stringify({ kind: 'TV-storage-probe-assembly-v1', sourceSha256: hash(source), assemblySha256: hash(assembly), assembly: assembly.toString('base64') }) + '\n')
    console.log(`Built storage probe assembly (${assembly.length} bytes)`)
  } finally {
    if (path.dirname(base) !== os.tmpdir() || !path.basename(base).startsWith('tv-storage-assembly-')) throw Error('Unexpected temporary directory')
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
