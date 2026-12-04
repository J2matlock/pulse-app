/**
 * Thumbnails of pictures kept on a record. Each comes from main as the whole
 * picture (a few MB), so a record with fifty phone photos asked for all of
 * them at once and held up every other request for seconds. They're now
 * fetched only when on screen, two at a time, and shrunk here (decoding stays
 * in this sandboxed window) so only a small copy stays in memory.
 */
import { IPC } from '../../shared/ipc-channels'
import { safeInvoke } from './safeInvoke'

/** Twice the 48 px square it is shown in, for high-density screens */
const THUMB_PX = 96
const AT_ONCE = 2

let running = 0
const waiting: Array<() => void> = []

function inTurn<T>(job: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      running++
      job().then(resolve, reject).finally(() => {
        running--
        waiting.shift()?.()
      })
    }
    if (running < AT_ONCE) start()
    else waiting.push(start)
  })
}

/** A small copy of the picture, or the picture itself when it can't be drawn smaller */
async function shrink(dataUrl: string, mime: string): Promise<string> {
  try {
    const img = new Image()
    img.src = dataUrl
    await img.decode()
    const scale = THUMB_PX / Math.min(img.naturalWidth, img.naturalHeight)
    if (!(scale < 1)) return dataUrl
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return dataUrl
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    // PNG keeps see-through parts; a photo is smaller as JPEG
    return canvas.toDataURL(mime === 'image/jpeg' ? 'image/jpeg' : 'image/png', 0.85)
  } catch {
    return dataUrl
  }
}

/** A thumbnail for this file, waiting its turn; null when there's none */
export function loadThumbnail(id: number, mime: string): Promise<string | null> {
  return inTurn(async () => {
    const r = await safeInvoke(IPC.ATTACHMENT_PREVIEW, id)
    return r.ok && r.data ? shrink(r.data.dataUrl, mime) : null
  })
}

/** Test seam: how many are being fetched and how many wait */
export function thumbnailQueueForTests(): { running: number; waiting: number } {
  return { running, waiting: waiting.length }
}
