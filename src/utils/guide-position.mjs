const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
export function guidePosition(box, viewport, cardHeight, preferredWidth = 360) {
  const margin = 16, gap = 20, padding = 6
  const width = Math.min(preferredWidth, viewport.width - margin * 2)
  const height = Math.min(cardHeight, viewport.height - margin * 2)
  const fallback = { left: (viewport.width - width) / 2, top: Math.max(margin, (viewport.height - height) / 2), width }
  if (!box) return { card: fallback, highlight: null, arrow: null }
  const left = Math.max(0, box.left - padding), right = Math.min(viewport.width, box.right + padding)
  const top = Math.max(0, box.top - padding), bottom = Math.min(viewport.height, box.bottom + padding)
  if (right <= left || bottom <= top) return { card: fallback, highlight: null, arrow: null }
  const highlight = { left, top, width: right - left, height: bottom - top }
  const centerX = (left + right) / 2, centerY = (top + bottom) / 2
  const x = clamp(centerX - width / 2, margin, viewport.width - width - margin)
  const y = clamp(centerY - height / 2, margin, viewport.height - height - margin)
  const candidates = [
    { left: x, top: bottom + gap, placement: 'below' },
    { left: x, top: top - height - gap, placement: 'above' },
    { left: right + gap, top: y, placement: 'right' },
    { left: left - width - gap, top: y, placement: 'left' }
  ]
  const chosen = candidates.find(card => card.left >= margin && card.top >= margin &&
    card.left + width <= viewport.width - margin && card.top + height <= viewport.height - margin)
  const card = { ...(chosen || fallback), width }
  let arrow = null
  if (chosen?.placement === 'below' || chosen?.placement === 'above') {
    const ax = clamp(centerX, card.left + 20, card.left + width - 20)
    arrow = { x1: ax, y1: chosen.placement === 'below' ? card.top : card.top + height,
      x2: ax, y2: chosen.placement === 'below' ? bottom + 3 : top - 3 }
  } else if (chosen) {
    const ay = clamp(centerY, card.top + 20, card.top + height - 20)
    arrow = { x1: chosen.placement === 'right' ? card.left : card.left + width, y1: ay,
      x2: chosen.placement === 'right' ? right + 3 : left - 3, y2: ay }
  }
  return { card, highlight, arrow }
}
