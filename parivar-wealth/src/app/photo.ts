/** Shrink a phone photo before upload (keeps storage well inside the free 1 GB). */
export async function compressImage(file: File, maxSide = 1600, quality = 0.72): Promise<Blob> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image()
      i.onload = () => res(i)
      i.onerror = () => rej(new Error(`"${file.name}" can't be opened as a photo. Use a JPG or PNG (iPhone HEIC photos need converting first)`))
      i.src = url
    })
    const s = Math.min(1, maxSide / Math.max(img.width, img.height))
    const c = document.createElement('canvas')
    c.width = Math.round(img.width * s)
    c.height = Math.round(img.height * s)
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
    return await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('The photo is too large for this phone. Try a smaller one'))), 'image/jpeg', quality))
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** "https://maps.google.com/?q=28.6,77.2" or ".../@28.6,77.2,15z" → coordinates */
export function parseMapLink(s: string): { lat: number; lng: number } | null {
  const m = s.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) || s.match(/[?&](?:q|query|ll)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/) || s.match(/^\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*$/)
  return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null
}

/** Biggest document we accept (the free database plan has 1 GB for everything). */
export const MAX_FILE = 15 * 1024 * 1024

const EXT: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', pdf: 'application/pdf',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  txt: 'text/plain', csv: 'text/csv', zip: 'application/zip', mp4: 'video/mp4',
}
export const mimeOf = (name: string) => EXT[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream'

/** What to show for a saved file: its own name, and whether it is a picture. */
export function fileInfo(path: string): { name: string; image: boolean } {
  if (path.startsWith('data:')) {
    const n = path.slice(0, 400).match(/;name=([^;,]+)/)
    return { name: n ? decodeURIComponent(n[1]) : 'Photo', image: /^data:image\/(jpeg|png|webp|gif)/.test(path) }
  }
  const name = (path.split('/').pop() ?? path).replace(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}-/, '')
  return { name, image: /\.(jpe?g|png|webp|gif)$/i.test(name) || !/\.\w{2,5}$/.test(name) }
}

/** Photos are made smaller; every other file is kept exactly as it is. */
export async function prepareUpload(f: File, demo: boolean): Promise<{ blob: Blob; name: string }> {
  if (/^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(f.name)) {
    try {
      const blob = await compressImage(f, demo ? 900 : 1600, demo ? 0.6 : 0.72)
      return { blob, name: `${(f.name || 'photo').replace(/\.\w+$/, '')}.jpg` }
    } catch (e) {
      if (!/heic|heif/i.test(f.name + f.type)) throw e // iPhone photos this browser can't open are kept as files
    }
  }
  const max = demo ? 1024 * 1024 : MAX_FILE
  if (!f.size) throw new Error(`"${f.name}" is empty`)
  if (f.size > max) throw new Error(`"${f.name}" is ${(f.size / 1048576).toFixed(1)} MB. The limit is ${max / 1048576} MB per file`)
  const type = f.type || mimeOf(f.name)
  // read it now: a file picked from Drive may not be readable later
  const buf = await f.arrayBuffer().catch(() => {
    throw new Error(`"${f.name}" could not be opened. Download it to the phone first, then choose the downloaded copy`)
  })
  return { blob: new Blob([buf], { type }), name: f.name }
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(String(r.result))
    r.onerror = () => rej(new Error('Could not read the photo'))
    r.readAsDataURL(blob)
  })
}
export function dataUrlToBlob(u: string): Blob {
  const [head, body] = u.split(',', 2)
  const bin = atob(body)
  const a = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i)
  return new Blob([a], { type: head.match(/data:([^;]+)/)?.[1] ?? 'image/jpeg' })
}
