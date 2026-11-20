const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')

async function main() {
  if (process.platform !== 'win32') throw Error('Windows is required to build the native scanner')
  const sourcePath = path.resolve(__dirname, '../electron/native-index-reader.cs')
  const target = path.resolve(__dirname, '../electron/native-index-precompiled.json')
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'tv-native-assembly-'))
  try {
    const source = await fs.readFile(sourcePath), assemblyPath = path.join(base, 'reader.dll')
    const executable = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const script = "$ErrorActionPreference='Stop';Add-Type -ReferencedAssemblies @('System.dll','System.Core.dll','System.Xml.dll','System.Runtime.Serialization.dll') -Path $env:TV_NATIVE_SOURCE -OutputAssembly $env:TV_NATIVE_OUTPUT"
    await new Promise((resolve, reject) => {
      const child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
        windowsHide: true, env: { ...process.env, TV_NATIVE_SOURCE: sourcePath, TV_NATIVE_OUTPUT: assemblyPath }, stdio: ['ignore', 'ignore', 'pipe'] })
      let error = ''; child.stderr.on('data', value => { error += value }); child.on('error', reject)
      child.on('close', code => code === 0 ? resolve() : reject(Error(error || `Compiler exited ${code}`)))
    })
    if (!(await fs.readFile(sourcePath)).equals(source)) throw Error('Scanner source changed during compilation')
    const assembly = await fs.readFile(assemblyPath), hash = bytes => createHash('sha256').update(bytes).digest('hex')
    await fs.writeFile(target, JSON.stringify({ kind: 'TV-native-scanner-assembly-v1', sourceSha256: hash(source), assemblySha256: hash(assembly), assembly: assembly.toString('base64') }) + '\n')
    console.log(`Built native scanner assembly (${assembly.length} bytes)`)
  } finally {
    if (path.dirname(base) !== os.tmpdir() || !path.basename(base).startsWith('tv-native-assembly-')) throw Error('Unexpected temporary directory')
    await fs.rm(base, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
