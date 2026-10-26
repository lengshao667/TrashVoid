const { parentPort, workerData } = require('node:worker_threads')
const fs = require('node:fs/promises')
const { setInstalledSoftwareLocations } = require('./installed-software-index')
const { setStorageRoots } = require('./cloud-storage')
setInstalledSoftwareLocations(workerData.installedSoftware)
setStorageRoots(workerData.storageRoots)
let reader
parentPort.on('message', async ({ id, operation, input }) => {
  try {
    let result
    if (operation === 'measure' && workerData.indexFilename) {
      reader ||= require('./unified-index-store').indexReader(workerData.indexFilename)
      result = reader.measure(input)
    } else if (operation === 'recognize' && !workerData.indexFilename) {
      const stat = await fs.lstat(input.target)
      if (!require('./identity-metadata').sameMetadata(stat, input.expectedMetadata)) throw Error('文件在检查期间发生变化，请重新查看。')
      const { stat: ignored, ...recognized } = await require('./recognition-engine').inspectRecognition(input.target, { ...input.options, expectedStat: stat })
      result = recognized
    } else throw Error('不支持的读取请求。')
    parentPort.postMessage({ id, result })
  } catch (error) { parentPort.postMessage({ id, error: error.message, code: error.code }) }
})
