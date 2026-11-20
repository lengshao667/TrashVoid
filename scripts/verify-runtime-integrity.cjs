const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const builder = path.dirname(require.resolve('app-builder-lib/package.json', { paths: [require.resolve('electron-builder')] }))
const resedit = require(require.resolve('resedit', { paths: [builder] }))
const { readAsarHeader } = require(path.join(builder, 'out/asar/asar.js'))
const { applyFusesToBuffer } = require('./after-pack-fuses.cjs')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

function expectedRuntime(original, archives) {
  // Reproduce the builder's one permitted transformation, not a permissive PE diff.
  const executable = resedit.NtExecutable.from(original)
  const resource = resedit.NtExecutableResource.from(executable)
  const versions = resedit.Resource.VersionInfo.fromEntries(resource.entries)
  if (versions.length !== 1) throw Error('无法确认原运行组件的版本资源。')
  const languages = versions[0].getAllLanguagesForStringValues()
  if (languages.length !== 1 || resource.entries.some(entry => entry.type === 'INTEGRITY')) throw Error('原运行组件资源不符合预期。')
  const integrity = Object.entries(archives).sort(([a], [b]) => a.localeCompare(b))
    .map(([file, value]) => ({ file: path.win32.normalize(file), alg: 'SHA256', value }))
  resource.entries.push({ type: 'INTEGRITY', id: 'ELECTRONASAR', lang: languages[0].lang,
    codepage: languages[0].codepage, bin: Buffer.from(JSON.stringify(integrity)) })
  resource.outputResource(executable)
  return Buffer.from(executable.generate())
}

function assertRuntime(expected, candidate) {
  if (!expected.equals(candidate)) throw Error('候选运行组件不等于原组件加当前 ASAR 完整性资源，停止更新。')
}

async function verifyRuntimeIntegrity(candidateDirectory, root = path.resolve(__dirname, '..')) {
  if (!path.isAbsolute(candidateDirectory || '')) throw Error('必须指定完整候选程序目录。')
  const metadata = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'))
  if (metadata.build.win.signAndEditExecutable !== false || metadata.build.win.signExecutable !== false) throw Error('普通交付不接受签名或其他主程序资源编辑。')
  const runtimeDirectory = path.resolve(root, metadata.build.electronDist)
  const original = await fs.readFile(path.join(runtimeDirectory, 'electron.exe'))
  const resources = path.join(candidateDirectory, 'resources')
  const archives = (await fs.readdir(resources)).filter(name => name.endsWith('.asar')).sort()
  if (JSON.stringify(archives) !== JSON.stringify(['app.asar', 'default_app.asar'])) throw Error('候选 ASAR 清单不符合当前打包约定。')
  const defaultArchive = await fs.readFile(path.join(resources, 'default_app.asar'))
  if (!defaultArchive.equals(await fs.readFile(path.join(runtimeDirectory, 'resources/default_app.asar')))) throw Error('候选默认 ASAR 与原运行组件不同。')
  const headers = {}
  for (const name of archives) headers[path.win32.join('resources', name)] = sha256((await readAsarHeader(path.join(resources, name))).header)
  const expected = await applyFusesToBuffer(expectedRuntime(original, headers))
  const candidate = await fs.readFile(path.join(candidateDirectory, 'TrashVoid.exe'))
  assertRuntime(expected, candidate)
  return { passed: true, exactExpectedRuntime: true, originalSHA256: sha256(original), candidateSHA256: sha256(candidate), asarHeaders: headers }
}

module.exports = { expectedRuntime, assertRuntime, verifyRuntimeIntegrity }
if (require.main === module) verifyRuntimeIntegrity(process.argv[2]).then(result => console.log(JSON.stringify(result)))
  .catch(error => { console.error(error.message); process.exitCode = 1 })
