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
