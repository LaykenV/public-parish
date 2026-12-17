// Local private candidates. Never send a page to a hosted OCR engine.
import { measureBlankScan } from '../convex/pipeline/readingScan'
import { sha256 } from '../convex/pipeline/readingOcr'
import { renderGray, runOcrCommand } from './v2-read-ocr'

export type Capture = {
  number: number
  digest: string
  rasterDigest: string
  engine: string
  mode: 'orientation' | 'blank' | 'no_text'
  text: string
  confidence: number[]
  confirm?: ReturnType<typeof checkClockwise>
  blank?: NonNullable<ReturnType<typeof measureBlankScan>>
}

export function wordsFromTsv(tsv: string) {
  const lines: string[] = []
  const confidence: number[] = []
  let previous = ''
  for (const line of tsv.split('\n')) {
    if (!line.startsWith('5\t')) continue
    const columns = line.split('\t')
    if (columns.length !== 12 || columns[1] !== '1')
      throw new Error('Unexpected OCR columns.')
    const score = Number(columns[10]),
      word = columns[11].trim()
    if (!word) continue
    if (!Number.isFinite(score) || score < 0 || score > 100)
      throw new Error('Missing OCR confidence.')
    const key = columns.slice(2, 5).join('.')
    if (key !== previous) lines.push(word)
    else lines[lines.length - 1] += ' ' + word
    previous = key
    confidence.push(Math.round(score * 100) / 100)
  }
  return { text: lines.join('\n'), confidence }
}

export function capturePage(
  bytes: Uint8Array,
  number: number,
  engine: string,
): Capture {
  const gray = renderGray(bytes, number)
  const header = {
    number,
    digest: sha256(bytes),
    rasterDigest: sha256(gray),
    engine,
  }
  const run = (mode: string, opts: string[] = []) =>
    runOcrCommand(
      'tesseract',
      ['stdin', 'stdout', '-l', 'eng', '--psm', mode, ...opts],
      gray,
      1024 * 1024,
      15_000,
    ).toString('utf8')
  const transcript = wordsFromTsv(run('1', ['-c', 'tessedit_create_tsv=1']))
  if (/[a-z0-9]/i.test(transcript.text))
    return { ...header, mode: 'orientation', ...transcript }
  const blank = measureBlankScan(gray, number, sha256)
  if (blank && !/[a-z0-9]/i.test(run('6') + run('3')))
    return { ...header, mode: 'blank', text: '', confidence: [], blank }
  return { ...header, mode: 'no_text', ...transcript }
}

// The Bossier budget scans put the narrative at right angles to the
// archival footer. Rotate the original raster, without cropping the page,
// and run an independent automatic layout without orientation detection.
export function rotateGrayClockwise(input: Uint8Array) {
  const header = /^P5\n(\d{1,4}) (\d{1,4})\n255\n/.exec(
    new TextDecoder().decode(input.subarray(0, 32)),
  )
  if (!header) throw new Error('Missing grayscale header.')
  const w = Number(header[1]),
    h = Number(header[2])
  const data = input.subarray(header[0].length)
  if (!w || !h || w > 2800 || h > 2800 || data.length !== w * h)
    throw new Error('Invalid grayscale dimensions.')
  const out = Buffer.allocUnsafe(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) out[x * h + h - 1 - y] = data[y * w + x]
  return Buffer.concat([Buffer.from('P5\n' + h + ' ' + w + '\n255\n'), out])
}

export function checkClockwise(bytes: Uint8Array, number: number) {
  const raster = renderGray(bytes, number)
  const rotated = rotateGrayClockwise(raster)
  const words = wordsFromTsv(
    runOcrCommand(
      'tesseract',
      [
        'stdin',
        'stdout',
        '-l',
        'eng',
        '--psm',
        '3',
        '-c',
        'tessedit_create_tsv=1',
      ],
      rotated,
      1024 * 1024,
      15_000,
    ).toString('utf8'),
  )
  return {
    mode: 'clockwise-psm3' as const,
    rasterDigest: sha256(raster),
    ...words,
  }
}
