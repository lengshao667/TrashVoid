// The scan-scope picker was removed from every page, so a scan always covers the whole selected
// drive. Callers keep using the same absolute-root shape the picker used to produce.
export function scanRoot(drive) {
  return String(drive || 'C:').trim().replace(/[\\/]+$/, '') + '\\'
}
