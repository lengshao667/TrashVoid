const path = require('node:path').win32

const normalized = value => path.normalize(String(value || '').trim().replace(/^"|"$/g, '')).replace(/\\+$/, '').toLowerCase()
const inside = (value, root) => value === root || value.startsWith(root + '\\')
const CORE_DIRECTORIES = /^(?:system32|syswow64|winsxs|installer|servicing|assembly|boot|efi|systemapps|fonts|cursors|media|resources|inf|ime|security|registration|policydefinitions|provisioning|microsoft\.net|prefetch)(?:\\|$)/i
const CORE_FILES = /^(?:explorer\.exe|regedit\.exe|splwow64\.exe|win\.ini|system\.ini|bootstat\.dat)$/i

function windowsRootFor(target) {
  const value = normalized(target)
  const configured = normalized(process.env.SystemRoot || 'C:\\Windows')
  if (inside(value, configured)) return configured
  return value.match(/^[a-z]:\\windows(?=\\|$)/i)?.[0] || ''
}

function isWindowsDirectoryPath(target) { return Boolean(windowsRootFor(target)) }

// A Windows location is a protection boundary, not proof that every child belongs to Windows.
function isSystemContentPath(target) {
  const value = normalized(target), root = windowsRootFor(value)
  if (root) {
    const relative = value.slice(root.length).replace(/^\\/, '')
    if (!relative || CORE_DIRECTORIES.test(relative) || CORE_FILES.test(relative)) return true
  }
  return /^[a-z]:\\(?:system volume information|\$recycle\.bin|recovery|boot|efi)(?:\\|$)/i.test(value) ||
    /^[a-z]:\\(?:pagefile\.sys|swapfile\.sys|hiberfil\.sys|bootmgr|bootnxt)$/i.test(value) ||
    /^[a-z]:\\programdata\\microsoft\\(?:windows|windows defender|crypto|protect|vault)(?:\\|$)/i.test(value) ||
    /^[a-z]:\\users\\[^\\]+\\ntuser\.dat(?:\.(?:log[12]?|blf)|\{[^\\]+\}.*)?$/i.test(value) ||
    /^[a-z]:\\users\\[^\\]+\\appdata\\local\\microsoft\\windows\\usrclass\.dat(?:\.(?:log[12]?|blf)|\{[^\\]+\}.*)?$/i.test(value)
}

const registeredFlag = value => value === true || value === 1 || value === '1'
module.exports = { isSystemContentPath, isWindowsDirectoryPath, registeredFlag }
