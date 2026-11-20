export function maskBagImage({ data, width, height }) {
  const seen = new Uint8Array(width * height), queue = []
  const add = (x, y) => {
    const p = y * width + x, i = p * 4
    if (seen[p] || Math.min(data[i], data[i + 1], data[i + 2]) < 245 || Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) > 12) return
    seen[p] = 1; queue.push(p)
  }
  for (let x = 0; x < width; x++) { add(x, 0); add(x, height - 1) }
  for (let y = 1; y < height - 1; y++) { add(0, y); add(width - 1, y) }
  for (let i = 0; i < queue.length; i++) {
    const p = queue[i], x = p % width, y = Math.floor(p / width)
    data[p * 4 + 3] = 0
    if (x > 0) add(x - 1, y); if (x < width - 1) add(x + 1, y)
    if (y > 0) add(x, y - 1); if (y < height - 1) add(x, y + 1)
  }
}
