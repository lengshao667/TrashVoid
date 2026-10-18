import phrases from '../../electron/plain-language-terms.json' with { type: 'json' }
// Apply the same wording to old cached results without changing their identities.
const protectedText = /(https?:\/\/[^\s<>“”"'\x60]+|[A-Za-z]:[\\/][^\r\n，。；;“”"'\x60]*|\x60[^\x60]*\x60|“[^”]*”|‘[^’]*’)/gu
export function splitProtectedText(value) { return value.split(protectedText) }
export function plainLanguage(value) {
  if (typeof value !== 'string') return value
  return splitProtectedText(value).map((part, index) => index % 2 ? part
    : phrases.reduce((text, [term, explanation]) => text.replaceAll(term, explanation), part)
      .replace(/\bWindows(?:\s+Windows)+\b/gi, 'Windows')).join('')
}
