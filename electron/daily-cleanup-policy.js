// Daily Cleanup (日常清理) focuses on low-friction caches that safely free space
// without triggering painful rebuild stutter or flooding the list with tiny logs.
//
// Excluded from Daily Cleanup:
// 1. GPU / system / browser shader caches — clearing causes game/UI stutter while
//    shaders recompile and they immediately regenerate.
// 2. IDE index & bytecode rebuild caches — clearing triggers slow full-project
//    re-indexing on next launch.
// 3. Diagnostic logs & crash dumps (category === 'diagnostic') — typically tiny
//    historical logs that clutter daily lists without meaningfully freeing space.

const DAILY_EXCLUDED_RULE_IDS = new Set([
  'windows.directx-shader-cache',
  'firefox.shader-cache',
  'chrome.gr-shader-cache',
  'chrome.dawn-shader-cache',
  'edge.gr-shader-cache',
  'edge.dawn-shader-cache',
  'nvidia.compute-cache',
  'nvidia.dx-cache',
  'nvidia.gl-cache',
  'amd.dx-cache',
  'amd.dx9-cache',
  'amd.dxc-cache',
  'amd.vulkan-cache',
  'amd.opengl-cache',
  'jetbrains.ide-cache',
  'android-studio.ide-cache',
  'vscode.cached-data'
])

function isDailyCleanupCandidate(candidate) {
  if (!candidate) return false
  const ruleId = String(candidate.ruleId || '').trim().toLowerCase()
  const category = String(candidate.ruleCategory || candidate.category || '').trim().toLowerCase()
  if (category === 'diagnostic') return false
  if (ruleId && DAILY_EXCLUDED_RULE_IDS.has(ruleId)) return false
  return true
}

module.exports = {
  DAILY_EXCLUDED_RULE_IDS,
  isDailyCleanupCandidate
}
