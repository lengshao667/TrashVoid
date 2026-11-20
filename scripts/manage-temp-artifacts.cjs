const path = require('node:path')
const { withDeliveryLock } = require('./delivery-state.cjs')
const { planRetirement, retireArtifacts, sweepStaleWorkspaces } = require('./temp-artifacts.cjs')
const root = path.resolve(__dirname, '..')
async function main(args = process.argv.slice(2)) {
  if (args.length > 1 || (args.length && !['--recycle', '--sweep'].includes(args[0]))) throw Error('仅支持不带参数查看、--recycle 移入回收站，或 --sweep 清理过期临时验收目录。')
  await withDeliveryLock(root, async lease => {
    const mode = args[0] === '--recycle' ? 'recycle' : args[0] === '--sweep' ? 'sweep' : 'preview'
    // Leftover verification copies are hundreds of megabytes each; deleting unregistered ones is
    // the only cleanup that actually returns space, because recycling keeps them on the same disk.
    const stale = mode === 'preview' ? null : await sweepStaleWorkspaces(root)
    const result = mode === 'recycle' ? await retireArtifacts(root, { assertHeld: () => lease.assertHeld() }) : await planRetirement(root)
    console.log(JSON.stringify({ mode, legacyDirectoriesAdopted: false, staleWorkspaces: stale && { removed: stale.removed.length, bytes: stale.bytes }, result }, null, 2))
  })
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1 })
module.exports = { main }
