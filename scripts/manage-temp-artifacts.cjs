const path = require('node:path')
const { withDeliveryLock } = require('./delivery-state.cjs')
const { planRetirement, retireArtifacts } = require('./temp-artifacts.cjs')
const root = path.resolve(__dirname, '..')
async function main(args = process.argv.slice(2)) {
  if (args.length > 1 || (args.length && args[0] !== '--recycle')) throw Error('仅支持不带参数查看，或 --recycle 移入回收站。')
  await withDeliveryLock(root, async lease => {
    const result = args[0] === '--recycle' ? await retireArtifacts(root, { assertHeld: () => lease.assertHeld() }) : await planRetirement(root)
    console.log(JSON.stringify({ mode: args[0] ? 'recycle' : 'preview', legacyDirectoriesAdopted: false, result }, null, 2))
  })
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1 })
module.exports = { main }
