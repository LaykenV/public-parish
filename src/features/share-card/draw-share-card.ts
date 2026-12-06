import { formatAmountShort, formatTimestamp } from '../../lib/format'
import { PLACE_LABELS, STATUS_LABELS } from '../../lib/labels'
import type { PublicReceipt, Tracker } from '../../lib/types'
import { clampLines, fitText, wrapText } from './wrap-text'

export type CardFormat = '4:5' | '9:16'

export type ShareCardData = {
  stamp: string
  headline: string
  // A dollar figure gets the highlighter. Anything else is set as text.
  figure: string | null
  moneyText: string
  status: string
  // Only a receipt was checked against a source PDF. A tracker was not.
  verified: boolean
}

const WIDTH = 1080
const PAD = 80
const INNER = WIDTH - PAD * 2
const SANS = '"Libre Franklin", system-ui, sans-serif'
const SERIF = '"Source Serif 4", Georgia, serif'
const INK = '#17131F'
const INK_SOFT = '#55505F'
const PAPER = '#FDFDFB'
const HIGHLIGHTER = '#FFE45C'
const VERIFIED = '#1E6B4A'

// 9:16 keeps everything between y=250 and y=1570, clear of platform UI.
const LAYOUT = {
  '4:5': { height: 1350, top: 0, bandTop: 1214 },
  '9:16': { height: 1920, top: 250, bandTop: 1460 },
} as const

export function cardFromReceipt(receipt: PublicReceipt): ShareCardData {
  const amount = receipt.moneyImpact.amountUsd
  return {
    stamp: [receipt.sourceName, PLACE_LABELS[receipt.jurisdictionSlug]]
      .filter(Boolean)
      .join(' · '),
    headline: receipt.headline,
    figure: amount === undefined ? null : formatAmountShort(amount),
    moneyText: receipt.moneyImpact.summary,
    status: `${STATUS_LABELS[receipt.status]} · Checked ${formatTimestamp(receipt.publishedAt)}`,
    verified: true,
  }
}

export function cardFromTracker(tracker: Tracker): ShareCardData {
  const total = tracker.totalDollarsLabel
  return {
    stamp: 'Public Parish tracker',
    headline: tracker.title,
    figure: total.startsWith('$') ? total : null,
    moneyText: total,
    status: tracker.statusLabel,
    verified: false,
  }
}

async function loadFonts() {
  await Promise.all([
    document.fonts.load(`900 80px ${SANS}`),
    document.fonts.load(`800 40px ${SANS}`),
    document.fonts.load(`700 28px ${SANS}`),
    document.fonts.load(`400 40px ${SERIF}`),
  ])
}

async function loadMark(): Promise<HTMLImageElement | null> {
  const image = new Image()
  image.src = '/apple-touch-icon.png'
  try {
    await image.decode()
    return image
  } catch {
    return null
  }
}

export async function drawShareCard(
  canvas: HTMLCanvasElement,
  data: ShareCardData,
  format: CardFormat,
): Promise<void> {
  const [, mark] = await Promise.all([loadFonts(), loadMark()])
  const { height, top, bandTop } = LAYOUT[format]
  canvas.width = WIDTH
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is not available.')
  const font = (spec: string, spacing = '0px') => {
    ctx.font = spec
    ctx.letterSpacing = spacing
    return (text: string) => ctx.measureText(text).width
  }

  ctx.fillStyle = PAPER
  ctx.fillRect(0, 0, WIDTH, height)
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'

  // Brand row and the heavy rule.
  let y = top + 80
  if (mark) ctx.drawImage(mark, PAD, y, 64, 64)
  ctx.fillStyle = INK
  font(`900 44px ${SANS}`, '-0.5px')
  ctx.fillText('PUBLIC PARISH', PAD + (mark ? 84 : 0), y + 48)
  y += 64 + 32
  ctx.fillRect(PAD, y, INNER, 6)
  y += 6 + 58

  // Source stamp line.
  ctx.fillStyle = INK_SOFT
  const measureStamp = font(`700 28px ${SANS}`, '3px')
  const stampLines = clampLines(
    wrapText(data.stamp.toUpperCase(), INNER, measureStamp),
    2,
    INNER,
    measureStamp,
  )
  stampLines.forEach((line, index) => {
    ctx.fillText(line, PAD, y + index * 38)
  })
  const headlineTop = y + (stampLines.length - 1) * 38 + 44

  // Bottom up: stamp, status, money. The headline gets what is left.
  const stampTop = bandTop - 64 - 92
  const statusBaseline = data.verified ? stampTop - 52 : bandTop - 64
  const moneyBottom = statusBaseline - 32 - 44

  let moneyTop: number
  if (data.figure) {
    const figure = data.figure
    let size = 150
    while (size > 64 && font(`900 ${size}px ${SANS}`)(figure) > INNER - 24) {
      size -= 6
    }
    const width = font(`900 ${size}px ${SANS}`, '-1px')(figure)
    const baseline = moneyBottom - size * 0.1
    moneyTop = baseline - size * 0.82
    ctx.fillStyle = HIGHLIGHTER
    ctx.fillRect(PAD, baseline - size * 0.8, width + 24, size * 0.9)
    ctx.fillStyle = INK
    ctx.fillText(figure, PAD + 12, baseline)
  } else {
    const measure = font(`400 40px ${SERIF}`)
    const lines = clampLines(
      wrapText(data.moneyText, INNER - 32, measure),
      4,
      INNER - 32,
      measure,
    )
    const blockHeight = lines.length * 52
    moneyTop = moneyBottom - blockHeight
    ctx.fillStyle = HIGHLIGHTER
    ctx.fillRect(PAD, moneyTop, 8, blockHeight)
    ctx.fillStyle = INK
    lines.forEach((line, index) => {
      ctx.fillText(line, PAD + 32, moneyTop + 38 + index * 52)
    })
  }

  const fit = fitText({
    text: data.headline,
    maxWidth: INNER,
    maxHeight: moneyTop - 56 - headlineTop,
    sizes: [96, 88, 80, 74, 68, 62, 56, 50, 44],
    lineHeight: 1.06,
    measureAt: (size) => font(`900 ${size}px ${SANS}`, '-1px'),
  })
  font(`900 ${fit.size}px ${SANS}`, '-1px')
  ctx.fillStyle = INK
  fit.lines.forEach((line, index) => {
    ctx.fillText(
      line,
      PAD,
      headlineTop + fit.size * 0.9 + index * fit.size * 1.06,
    )
  })

  ctx.fillStyle = INK_SOFT
  const measureStatus = font(`700 32px ${SANS}`)
  const [statusLine] = clampLines(
    wrapText(data.status, INNER, measureStatus),
    1,
    INNER,
    measureStatus,
  )
  ctx.fillText(statusLine, PAD, statusBaseline)

  if (data.verified) drawStamp(ctx, stampTop, font)

  // The ink band with the address.
  ctx.fillStyle = INK
  ctx.fillRect(0, bandTop, WIDTH, height - bandTop)
  ctx.fillStyle = PAPER
  ctx.textAlign = 'center'
  font(`800 44px ${SANS}`, '1px')
  ctx.fillText('publicparish.com', WIDTH / 2, bandTop + 82)
  ctx.textAlign = 'left'
}

function drawStamp(
  ctx: CanvasRenderingContext2D,
  top: number,
  font: (spec: string, spacing?: string) => (text: string) => number,
) {
  const word = 'VERIFIED'
  const wordWidth = font(`800 44px ${SANS}`, '6px')(word)
  const boxWidth = wordWidth + 56
  const boxHeight = 88
  ctx.save()
  ctx.translate(PAD + boxWidth / 2, top + boxHeight / 2)
  ctx.rotate((-2 * Math.PI) / 180)
  ctx.strokeStyle = VERIFIED
  ctx.lineWidth = 4
  ctx.strokeRect(-boxWidth / 2, -boxHeight / 2, boxWidth, boxHeight)
  ctx.strokeRect(
    -boxWidth / 2 + 9,
    -boxHeight / 2 + 9,
    boxWidth - 18,
    boxHeight - 18,
  )
  ctx.fillStyle = VERIFIED
  ctx.textAlign = 'center'
  ctx.fillText(word, 3, 16)
  ctx.restore()

  const left = PAD + boxWidth + 36
  const measure = font(`700 30px ${SANS}`)
  const lines = wrapText(
    'Checked against the official PDF',
    WIDTH - PAD - left,
    measure,
  ).slice(0, 2)
  const first = top + boxHeight / 2 + 10 - (lines.length - 1) * 19
  ctx.fillStyle = VERIFIED
  ctx.textAlign = 'left'
  lines.forEach((line, index) => {
    ctx.fillText(line, left, first + index * 38)
  })
}

export function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error('The image did not render.')),
      'image/png',
    )
  })
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
