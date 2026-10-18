const path = require('node:path')
const { withDeliveryLock } = require('./delivery-state.cjs')
const { spawn } = require('node:child_process')
const root = path.resolve(__dirname, '..')
withDeliveryLock(root, async lease => {
  lease.assertHeld()
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js'), 'build'], { cwd: root, windowsHide: true, stdio: 'inherit' })
    child.on('error', reject); child.on('close', code => code === 0 ? resolve() : reject(Error('界面构建失败。')))
  })
  lease.assertHeld()
}).catch(error => { console.error(error.message); process.exitCode = 1 })
