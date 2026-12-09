'use strict'

const { workerData } = require('node:worker_threads')
const { buildFtsCacheSync } = require('./search-fts-cache')

try {
  buildFtsCacheSync(workerData.indexFilename, workerData.cacheFilename, workerData.expectedStamp)
} catch {}
