'use node'

// A blank result is a measurement of a raster from the archived PDF. It
// cannot be supplied as OCR text or quoted as part of a public record.
export type BlankScan = {
  kind: 'blank-scan'
  number: number
  rasterDigest: string
  width: number
  height: number
  nonwhite: number
  ink: number
  traces: number
  largestArea: number
  largestExtent: number
  // Only a separately verified local repair may opt in to an interior back.
  duplexBack?: true
}

const counters = [
  'nonwhite',
  'ink',
  'traces',
  'largestArea',
  'largestExtent',
] as const

export function validBlankScan(
  value: unknown,
  number: number,
): value is BlankScan {
  if (!value || typeof value !== 'object') return false
  const row = value as Omit<BlankScan, 'kind'> & { kind?: unknown }
  const pixels = row.width * row.height
  return (
    (!('duplexBack' in value) ||
      (value.duplexBack === true &&
        number % 2 === 0 &&
        row.nonwhite <= 12 &&
        row.traces <= 8 &&
        row.ink <= 4 &&
        row.largestArea <= 5 &&
        row.largestExtent <= 3)) &&
    row.kind === 'blank-scan' &&
    row.number === number &&
    typeof row.rasterDigest === 'string' &&
    /^[a-f0-9]{64}$/.test(row.rasterDigest) &&
    Number.isSafeInteger(row.width) &&
    Number.isSafeInteger(row.height) &&
    Math.max(row.width, row.height) === 2800 &&
    Math.min(row.width, row.height) >= 1600 &&
    counters.every((k) => Number.isSafeInteger(row[k]) && row[k] >= 0) &&
    row.nonwhite <= pixels / 250 &&
    row.traces <= Math.min(row.nonwhite, 128) &&
    row.ink <= Math.min(row.traces, 40) &&
    row.largestArea <= Math.min(row.traces, 36) &&
    row.largestExtent <= Math.min(row.largestArea, 16) &&
    (row.traces === 0 || row.largestExtent > 0)
  )
}

// Accept only a full-resolution binary PGM from pdftoppm.
function raster(image: Uint8Array) {
  const header = /^P5\n(\d{4}) (\d{4})\n255\n/.exec(
    new TextDecoder().decode(image.subarray(0, 32)),
  )
  if (!header) return null
  const width = Number(header[1])
  const height = Number(header[2])
  const pixels = image.subarray(header[0].length)
  if (
    Math.max(width, height) !== 2800 ||
    Math.min(width, height) < 1600 ||
    pixels.length !== width * height
  )
    return null
  return { width, height, pixels }
}

// A flat slide between white bands can make both standard OCR layouts
// read nothing. Separate the sparse dark glyphs from the dominant shade.
// Keep this copy out of the blank-page check and the original's digest.
export function contrastSlide(image: Uint8Array) {
  const data = raster(image)
  if (!data || data.width <= data.height) return null
  const { pixels } = data
  const counts = new Uint32Array(256)
  for (const value of pixels) counts[value]++
  const background = counts.findIndex((n) => n > pixels.length * 0.6)
  if (
    background < 110 ||
    background > 235 ||
    counts[255] < pixels.length * 0.1 ||
    counts[background] + counts[255] < pixels.length * 0.92
  )
    return null
  const band = Math.floor(pixels.length / 20)
  if (
    pixels.subarray(0, band).some((v) => v !== 255) ||
    pixels.subarray(-band).some((v) => v !== 255)
  )
    return null
  const cutoff = background - 25
  if (
    counts.subarray(0, cutoff).reduce((a, b) => a + b, 0) <
    pixels.length * 0.005
  )
    return null
  const copy = new Uint8Array(image)
  const mask = copy.subarray(copy.length - pixels.length)
  for (let i = 0; i < pixels.length; i++) mask[i] = pixels[i] < cutoff ? 0 : 255
  return copy
}

// Dark marks anywhere count. Include faint interior marks down to gray
// 239. A pale scanner seam can fall within the outer 1%, where it still
// counts toward the whole-page nonwhite limit.
export function measureBlankScan(
  image: Uint8Array,
  number: number,
  hash: (data: Uint8Array) => string,
): BlankScan | null {
  const data = raster(image)
  if (!data) return null
  const { width, height, pixels } = data
  const marks = new Set<number>()
  let nonwhite = 0,
    ink = 0
  for (const [i, gray] of pixels.entries()) {
    if (gray === 255) continue
    if (++nonwhite > pixels.length / 250) return null
    const x = i % width,
      y = Math.floor(i / width)
    if (gray < 224) {
      if (++ink > 40) return null
    } else if (
      gray >= 240 ||
      x < width / 100 ||
      x >= width * 0.99 ||
      y < height / 100 ||
      y >= height * 0.99
    )
      continue
    marks.add(i)
    if (marks.size > 128) return null
  }
  const traces = marks.size
  let largestArea = 0,
    largestExtent = 0
  // An isolated signature stroke or check mark can be small yet long.
  // Follow all eight neighbors and reject contiguous marks of that size.
  for (const start of marks) {
    const group = [start]
    marks.delete(start)
    let minX = width,
      minY = height,
      maxX = 0,
      maxY = 0
    for (const point of group) {
      const x = point % width,
        y = Math.floor(point / width)
      minX = Math.min(x, minX)
      minY = Math.min(y, minY)
      maxX = Math.max(x, maxX)
      maxY = Math.max(y, maxY)
      for (let dx = -1; dx <= 1; dx++) {
        if (x + dx < 0 || x + dx >= width) continue
        for (let dy = -1; dy <= 1; dy++) {
          const k = point + dx + dy * width
          if (marks.delete(k)) group.push(k)
        }
      }
    }
    largestArea = Math.max(largestArea, group.length)
    largestExtent = Math.max(largestExtent, maxX - minX + 1, maxY - minY + 1)
  }
  const measured: BlankScan = {
    kind: 'blank-scan',
    number,
    rasterDigest: hash(image),
    width,
    height,
    nonwhite,
    ink,
    traces,
    largestArea,
    largestExtent,
  }
  return validBlankScan(measured, number) ? measured : null
}
