import { formatAmountShort, formatTimestamp } from '../../lib/format'
import { CATEGORY_LABELS, PLACE_SHORT } from '../../lib/labels'
import { chicagoDay, formatCalendarDay } from '../../lib/chicago-day'
import { noticeHeadline, receiptDisplay } from '../../lib/receipt-display'
import { trackerDisplay } from '../../../convex/trackerStats'
import type { PublicReceipt, Tracker } from '../../lib/types'
import { clampLines, fitText, wrapText } from './wrap-text'

export type CardFormat = '4:5' | '9:16'

export type ShareCardData = {
  // Place and source, or "Tracker". One quiet line over the headline.
  kicker: string
  headline: string
  // A dollar figure is the hero. Without one, moneyText is set in its place.
  figure: string | null
  moneyText: string
  status: string
  path: string
  // Only a receipt was checked against a source PDF. A tracker was not.
  verified: boolean
}

const WIDTH = 1080
const PAD = 84
const INNER = WIDTH - PAD * 2
const SANS = 'Inter, system-ui, -apple-system, "Segoe UI", sans-serif'
const WHITE = '#FFFFFF'
const INK = '#1F1B2E'
const INK_SOFT = '#5F5B6C'
const LINE = '#E5E7EB'
const VIOLET = '#5B3A9E'
const VIOLET_TINT = '#F3EFFB'
const VERIFIED = '#1E6B4A'
const VERIFIED_TINT = '#E8F5EE'

// 9:16 keeps everything between y=250 and y=1570, clear of platform UI.
const LAYOUT = {
  '4:5': { height: 1350, top: 0, bottom: 1350 },
  '9:16': { height: 1920, top: 250, bottom: 1570 },
} as const

function cardStatus(display: ReturnType<typeof receiptDisplay>) {
  const { deadline, status } = display
  if (!deadline) return status
  if (deadline.kind === 'upcoming') {
    return `${status} · ${display.notice ? '' : 'Next step '}${formatCalendarDay(deadline.date)}`
  }
  return `${status} · ${display.note}`
}

export function cardFromReceipt(
  receipt: PublicReceipt,
  today = chicagoDay(),
): ShareCardData {
  const amount = receipt.moneyImpact.amountUsd
  const display = receiptDisplay(receipt, today)
  return {
    kicker: [
      formatTimestamp(receipt.publishedAt),
      PLACE_SHORT[receipt.jurisdictionSlug],
      receipt.sourceName,
    ]
      .filter(Boolean)
      .join(' · '),
    headline: noticeHeadline(receipt.headline, display),
    figure: amount === undefined ? null : formatAmountShort(amount),
    moneyText: display.inactive
      ? (display.result ?? 'See the original record.')
      : receipt.moneyImpact.summary,
    status:
      display.inactive && display.deadline && amount === undefined
        ? `${display.status} · ${display.deadline.text}`
        : cardStatus(display),
    path: `/receipt/${receipt.slug}`,
    verified: !display.notice,
  }
}

export function cardFromTracker(
  tracker: Tracker,
  receipts: readonly PublicReceipt[] = [],
  today = chicagoDay(),
): ShareCardData {
  const { latest } = trackerDisplay(receipts, today)
  return {
    kicker: `${PLACE_SHORT[tracker.jurisdictionSlug]} · ${CATEGORY_LABELS[tracker.category]}`,
    headline: tracker.title,
    figure: null,
    moneyText: tracker.summaryPlainEnglish,
    status:
      tracker.archivedAt !== undefined
        ? 'Archived'
        : latest
          ? `Receipt · ${cardStatus(latest.display)}`
          : 'Tracker',
    path: `/tracker/${tracker.slug}`,
    verified: false,
  }
}

// Inter is a variable font on the page. Wait for it, so the first card is
// not drawn in the fallback face. A missing font falls back to system sans.
async function loadFonts() {
  try {
    await Promise.all([
      document.fonts.load('700 48px Inter'),
      document.fonts.load('500 48px Inter'),
    ])
    await document.fonts.ready
  } catch {
    // Draw with the fallback.
  }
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

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  ctx.beginPath()
  ctx.roundRect(x, y, width, height, radius)
  ctx.fill()
}

export async function drawShareCard(
  canvas: HTMLCanvasElement,
  data: ShareCardData,
  format: CardFormat,
): Promise<void> {
  const [, mark] = await Promise.all([loadFonts(), loadMark()])
  const { height, top, bottom } = LAYOUT[format]
  canvas.width = WIDTH
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is not available.')
  const font = (spec: string, spacing = '0px') => {
    ctx.font = spec
    ctx.letterSpacing = spacing
    return (text: string) => ctx.measureText(text).width
  }

  ctx.fillStyle = WHITE
  ctx.fillRect(0, 0, WIDTH, height)
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'

  // Brand row.
  let y = top + 76
  const markSize = 76
  if (mark) {
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(PAD, y, markSize, markSize, 18)
    ctx.clip()
    ctx.drawImage(mark, PAD, y, markSize, markSize)
    ctx.restore()
  }
  ctx.fillStyle = INK
  font(`700 42px ${SANS}`, '-0.8px')
  ctx.fillText('Public Parish', PAD + (mark ? markSize + 22 : 0), y + 52)
  y += markSize + 72

  // Place and source.
  ctx.fillStyle = INK_SOFT
  const measureKicker = font(`500 32px ${SANS}`, '-0.2px')
  const kickerLines = clampLines(
    wrapText(data.kicker, INNER, measureKicker),
    2,
    INNER,
    measureKicker,
  )
  kickerLines.forEach((line, index) => {
    ctx.fillText(line, PAD, y + index * 42)
  })
  const headlineTop = y + (kickerLines.length - 1) * 42 + 40

  // Bottom up: the address, the verified row, the money. The headline gets
  // what is left.
  const footerRule = bottom - 128
  ctx.fillStyle = LINE
  ctx.fillRect(PAD, footerRule, INNER, 2)
  ctx.fillStyle = VIOLET
  // A PNG cannot carry a clickable link. Keep the record and correction
  // address readable even for a long receipt slug.
  const address = fitText({
    text: `Records and corrections · publicparish.com${data.path}`,
    maxWidth: INNER,
    maxHeight: 106,
    sizes: [30, 28, 26, 24, 22, 20, 18, 16],
    lineHeight: 1.15,
    measureAt: (size) => font(`600 ${size}px ${SANS}`),
  })
  font(`600 ${address.size}px ${SANS}`)
  address.lines.forEach((line, i) =>
    ctx.fillText(line, PAD, footerRule + 12 + address.size * (1 + 1.15 * i)),
  )

  const rowHeight = 68
  const statusLeft = data.verified ? verifiedRight(font) + 24 : PAD
  const statusWidth = WIDTH - PAD - statusLeft
  const measureStatus = font(`500 30px ${SANS}`, '-0.2px')
  const statusLines = wrapText(data.status, statusWidth, measureStatus)
  const rowTop = footerRule - 48 - Math.max(rowHeight, statusLines.length * 38)
  if (data.verified) drawVerified(ctx, rowTop, rowHeight, font)
  ctx.fillStyle = INK_SOFT
  font(`500 30px ${SANS}`, '-0.2px')
  statusLines.forEach((line, i) => {
    ctx.fillText(
      line,
      statusLeft,
      rowTop + (statusLines.length === 1 ? 45 : 30) + i * 38,
    )
  })

  const blockBottom = rowTop - 44
  const blockPad = 52
  let blockTop: number
  ctx.fillStyle = VIOLET_TINT
  if (data.figure) {
    const figure = data.figure
    let size = 220
    while (
      size > 72 &&
      font(`700 ${size}px ${SANS}`, '-4px')(figure) > INNER - blockPad * 2
    ) {
      size -= 6
    }
    const capHeight = size * 0.73
    blockTop = blockBottom - capHeight - blockPad * 2
    roundRect(ctx, PAD, blockTop, INNER, blockBottom - blockTop, 40)
    ctx.fillStyle = VIOLET
    font(`700 ${size}px ${SANS}`, `${-size * 0.03}px`)
    ctx.fillText(figure, PAD + blockPad, blockTop + blockPad + capHeight)
  } else {
    const size = 40
    const lineHeight = 54
    const measure = font(`600 ${size}px ${SANS}`, '-0.6px')
    const lines = clampLines(
      wrapText(data.moneyText, INNER - blockPad * 2, measure),
      4,
      INNER - blockPad * 2,
      measure,
    )
    const textHeight = size * 0.73 + (lines.length - 1) * lineHeight
    blockTop = blockBottom - textHeight - blockPad * 2 - 8
    roundRect(ctx, PAD, blockTop, INNER, blockBottom - blockTop, 40)
    ctx.fillStyle = INK
    lines.forEach((line, index) => {
      ctx.fillText(
        line,
        PAD + blockPad,
        blockTop + blockPad + size * 0.73 + index * lineHeight,
      )
    })
  }

  const fit = fitText({
    text: data.headline,
    maxWidth: INNER,
    maxHeight: blockTop - 56 - headlineTop,
    sizes: [92, 86, 80, 74, 68, 62, 56, 50, 46, 42],
    lineHeight: 1.12,
    measureAt: (size) => font(`700 ${size}px ${SANS}`, `${-size * 0.025}px`),
  })
  font(`700 ${fit.size}px ${SANS}`, `${-fit.size * 0.025}px`)
  ctx.fillStyle = INK
  fit.lines.forEach((line, index) => {
    ctx.fillText(
      line,
      PAD,
      headlineTop + fit.size * 0.88 + index * fit.size * 1.12,
    )
  })
}

function verifiedRight(
  font: (spec: string, spacing?: string) => (text: string) => number,
) {
  return (
    PAD + 28 + 30 + 14 + font(`600 32px ${SANS}`, '-0.3px')('Verified') + 32
  )
}

// A green "Verified" pill with a check.
function drawVerified(
  ctx: CanvasRenderingContext2D,
  top: number,
  height: number,
  font: (spec: string, spacing?: string) => (text: string) => number,
) {
  const word = 'Verified'
  const check = 30
  const width = verifiedRight(font) - PAD
  ctx.fillStyle = VERIFIED_TINT
  roundRect(ctx, PAD, top, width, height, height / 2)

  const cx = PAD + 28
  const cy = top + height / 2
  ctx.strokeStyle = VERIFIED
  ctx.lineWidth = 5
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.moveTo(cx + check * 0.12, cy + check * 0.02)
  ctx.lineTo(cx + check * 0.4, cy + check * 0.3)
  ctx.lineTo(cx + check * 0.9, cy - check * 0.28)
  ctx.stroke()

  ctx.fillStyle = VERIFIED
  ctx.fillText(word, cx + check + 14, cy + 11.5)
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
