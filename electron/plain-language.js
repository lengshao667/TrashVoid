// Only explanation text is simplified. Names, paths and evidence fields stay intact.
const phrases = require('./plain-language-terms.json')
const protectedText = /(https?:\/\/[^\s<>“”"'\x60]+|[A-Za-z]:[\\/][^\r\n，。；;“”"'\x60]*|\x60[^\x60]*\x60|“[^”]*”|‘[^’]*’)/gu
function plainLanguage(value) {
  if (typeof value !== 'string') return value
  return value.split(protectedText).map((part, index) => index % 2 ? part
    : phrases.reduce((text, [term, explanation]) => text.replaceAll(term, explanation), part)
      .replace(/\bWindows(?:\s+Windows)+\b/gi, 'Windows')).join('')
}
module.exports = { plainLanguage }
