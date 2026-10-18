function monitorFileKey(stat, target) {
  return stat.ino > 0n ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs || 0n}`
    : 'path:' + (process.platform === 'win32' ? target.toLowerCase() : target)
}
const monitorGroupKey = group => JSON.stringify([group.groupPath || group.path, group.dateCategory || 'known'])
module.exports = { monitorFileKey, monitorGroupKey }
