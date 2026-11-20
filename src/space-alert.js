const params = new URLSearchParams(location.search)
const drive = params.get('drive') || 'C:'
const freeGb = Number(params.get('free')) || 0
const thresholdGb = Number(params.get('threshold')) || 20

const detail = document.getElementById('alert-detail')
if (detail) {
  // Floor rather than round: 19.96 GB must not print as "20.0 GB" right next to
  // "below your 20 GB" — that reads like a contradiction.
  const floor = (value, digits) => Math.floor(value * 10 ** digits) / 10 ** digits
  const free = freeGb >= 10 ? floor(freeGb, 1).toFixed(1) : floor(freeGb, 2).toFixed(2)
    // A test card may be opened above the threshold; saying "below your 13 GB" while
  // showing 15.3 GB would be plainly wrong, so the sentence follows the numbers.
  if (freeGb >= thresholdGb) {
    detail.textContent = `${drive} 还剩 ${free} GB，还没到你设的 ${thresholdGb} GB 提醒线。这张是测试卡片。`
  } else {
    detail.textContent = `${drive} 只剩 ${free} GB，低于你设的 ${thresholdGb} GB。清理缓存可以马上腾出空间。`
  }
}

function act(kind) {
  const bridge = window.spaceAlert
  if (bridge && typeof bridge.action === 'function') bridge.action(kind)
  else window.close()
}

document.getElementById('clean')?.addEventListener('click', () => act('clean'))
document.getElementById('later')?.addEventListener('click', () => act('dismiss'))
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') act('dismiss')
})
