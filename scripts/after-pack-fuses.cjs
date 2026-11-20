// electron-builder 26 does not expose Electron fuses in its config, so flip the
// dangerous defaults here: a packaged TrashVoid should never run as plain Node,
// accept inspector flags, or load code from loose files next to app.asar.
const fs = require('node:fs')
const path = require('node:path')

function resolveFuses() {
  const roots = [
    path.dirname(require.resolve('electron-builder/package.json')),
    path.join(__dirname, '..')
  ]
  for (const root of roots) {
    try {
      return require(require.resolve('@electron/fuses', { paths: [root] }))
    } catch {}
  }
  throw new Error('找不到 @electron/fuses，无法关闭 Electron 的危险默认开关。')
}

function fuseOptions() {
  const { FuseVersion, FuseV1Options } = resolveFuses()
  return {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true
  }
}

async function applyFuses(executablePath) {
  if (!fs.existsSync(executablePath)) throw new Error(`待设置安全开关的程序不存在：${executablePath}`)
  const { flipFuses } = resolveFuses()
  await flipFuses(executablePath, fuseOptions())
  return executablePath
}

// Verification rebuilds the expected executable in memory, so it needs the same
// fuse flips applied to a scratch copy before comparing bytes.
async function applyFusesToBuffer(bytes) {
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'tv-fuse-check-'))
  const scratch = path.join(directory, 'candidate.exe')
  try {
    fs.writeFileSync(scratch, bytes)
    await applyFuses(scratch)
    return fs.readFileSync(scratch)
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

// electron-builder also looks up a named export matching the hook name before
// falling back to `default`, so export both shapes.
async function afterPack(context) {
  if (context?.electronPlatformName && context.electronPlatformName !== 'win32') return
  const productFilename = context?.packager?.appInfo?.productFilename
  if (!productFilename || !context?.appOutDir) throw new Error('afterPack 缺少打包上下文。')
  const executablePath = path.join(context.appOutDir, `${productFilename}.exe`)
  await applyFuses(executablePath)
  console.log(`[after-pack] 已关闭 Electron 危险默认开关：${path.basename(executablePath)}`)
}

exports.afterPack = afterPack
exports.default = afterPack

exports.applyFuses = applyFuses
exports.applyFusesToBuffer = applyFusesToBuffer
