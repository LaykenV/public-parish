// Local Poppler and Tesseract only. No files or network requests.
import { spawnSync } from 'node:child_process'

import { contrastSlide, measureBlankScan } from '../convex/pipeline/readingScan'
import { noisyScan, sha256 } from '../convex/pipeline/readingOcr'
import type { OcrResult } from '../convex/pipeline/readingOcr'
import { MAX_PACKET_PAGES } from '../convex/pipeline/segments'
import { MAX_PDF_BYTES } from '../convex/sources/http'

export function runOcrCommand(
  command: string,
  args: string[],
  input: Uint8Array,
  maxBuffer: number,
  timeout = 13_000,
) {
  const child = spawnSync(command, args, {
    input,
    maxBuffer,
    timeout,
    killSignal: 'SIGKILL',
    env: { ...process.env, OMP_THREAD_LIMIT: '1' },
  })
  if (child.error || child.status !== 0)
    throw new Error(`${command} did not complete.`)
  return child.stdout
}

export function localOcrEngine(
  recoverRotation = false,
  recoverSlides = false,
): string {
  runOcrCommand('pdftoppm', ['-v'], Buffer.alloc(0), 1024 * 64)
  const version = runOcrCommand(
    'tesseract',
    ['--version'],
    Buffer.alloc(0),
    1024 * 64,
  )
    .toString('utf8')
    .split('\n')[0]
  return `${version} eng psm6/3${recoverRotation ? '/1' : ''}${recoverSlides ? '/11 contrast' : ''} grayscale 2800px`
}

export function renderGray(bytes: Uint8Array, number: number) {
  if (
    !Number.isSafeInteger(number) ||
    number < 1 ||
    number > MAX_PACKET_PAGES ||
    !bytes.length ||
    bytes.length > MAX_PDF_BYTES
  ) {
    throw new Error('Bad OCR page or packet size.')
  }
  // Pipe exactly the archived bytes. No interpolated shell commands, URLs,
  // secondary file reads or temporary raster files.
  const page = String(number)
  return runOcrCommand(
    'pdftoppm',
    [
      '-f',
      page,
      '-l',
      page,
      '-gray',
      '-singlefile',
      '-scale-to',
      '2800',
      '-q',
      '-',
    ],
    bytes,
    8 * 1024 * 1024,
  )
}

export async function localOcr(
  bytes: Uint8Array,
  number: number,
  recoverRotation = false,
  recoverSlides = false,
): Promise<OcrResult> {
  const image = renderGray(bytes, number)
  const recognize = (mode: string, raster: Uint8Array = image) =>
    runOcrCommand(
      'tesseract',
      ['stdin', 'stdout', '-l', 'eng', '--psm', mode],
      raster,
      128 * 1024,
      mode === '11' ? 5_000 : 13_000,
    )
      .toString('utf8')
      .trim()
  let text = recognize('6')
  if (recoverRotation && noisyScan(text)) {
    // A sideways table can generate fluent-looking nonsense. Accept only
    // this printed form with its own title and independent column anchors.
    // The reader holds the authorization for a signature check either way.
    const rotated = recognize('1')
    if (
      /AUTHORIZATION FOR BUDGETARY REVISIONS/i.test(rotated.slice(0, 250)) &&
      /Budget Adjustment Codes/i.test(rotated) &&
      /Total Adjustments/i.test(rotated) &&
      !noisyScan(rotated)
    )
      return rotated
    return text
  }
  // PSC captions have a docket in a separate column. Assuming one
  // block can silently omit that number and two lines of the caption.
  if (
    /\bBEFORE THE\b/i.test(text.slice(0, 600)) &&
    /LOUISIANA PUBLIC SERVICE COMMISSION/i.test(text.slice(0, 600))
  ) {
    const columns = recognize('3')
    if (
      /\bDOCKET NO\.?\s+[A-Z]-\d{5}\b/i.test(columns.slice(0, 600)) &&
      columns.length >= text.length * 0.85
    )
      return columns
  } else if (text.replace(/[^a-z0-9]/gi, '').length < 8) {
    const fallback = recognize('3')
    if (!/[a-z0-9]/i.test(text + fallback)) {
      const scan = measureBlankScan(image, number, sha256)
      if (scan) return scan
      const mask = recoverSlides ? contrastSlide(image) : null
      if (mask) {
        const title = recognize('11', mask)
        if (
          title.length <= 175 &&
          title.split(/\n+/).length <= 3 &&
          /[a-z]{6}/i.test(title) &&
          /^[a-z\d\s.&?()/-]+$/i.test(title)
        )
          return title
      }
    }
    text = fallback
  }
  return text
}
