import { maskBagImage } from '../utils/bag-mask.mjs'

self.onmessage = async ({ data: image }) => {
  try {
    const canvas = new OffscreenCanvas(image.width, image.height)
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw Error('Canvas unavailable')
    context.drawImage(image, 0, 0)
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
    maskBagImage(pixels)
    context.putImageData(pixels, 0, 0)
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    self.postMessage({ src: new FileReaderSync().readAsDataURL(blob) })
  } catch {
    self.postMessage({ error: true })
  } finally { image.close() }
}
