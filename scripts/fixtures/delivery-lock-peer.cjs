const path = require('node:path')
const { withDeliveryLock } = require('../delivery-state.cjs')
const root = process.argv[2]
if (!path.isAbsolute(root || '') || !path.basename(root).startsWith('trashvoid-delivery-test-')) throw Error('Isolated delivery test directory required')
withDeliveryLock(root, async () => { console.log('acquired') })
  .catch(error => { console.log(error.message); process.exitCode = 2 })
