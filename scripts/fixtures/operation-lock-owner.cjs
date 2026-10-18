const path = require('node:path')
const { acquireWindowsFileLease } = require('../../electron/file-operation-lock')
const root = process.env.TV_OPERATION_TEST_ROOT
if (!process.send || !path.isAbsolute(root || '') || !path.basename(root).startsWith('trashvoid-operation-lock-')) throw Error('Isolated IPC test owner required')
let lease
process.on('message', async message => {
  if (message !== 'release' || !lease) return
  await lease.release(); process.send('released'); process.disconnect()
})
acquireWindowsFileLease(path.join(root, 'file-operations.lock')).then(value => {
  lease = value; process.send('locked')
}).catch(error => { process.send({ error: error.code }); process.exitCode = 1; process.disconnect() })
