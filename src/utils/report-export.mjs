export function escapeCsv(value) {
  let text = String(value ?? '')
  if (typeof value === 'string' && /^[\s\uFEFF]*[=+\-@]/u.test(text)) text = "'" + text
  return /[",\r\n]/u.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}
