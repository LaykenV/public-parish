'use node'

import type { TextItem } from 'unpdf/pdfjs'
import { renderPageItems } from '../sources/pdfText'

// Lafayette prints an amendment number in both margins. The PDF writes
// those numbers first, then the descriptions in arbitrary order. Restoring
// each row by its physical coordinates keeps the amount and any FAILED
// stamp with their own proposal. No number, outcome or label is inferred.
type Run = { x: number; y: number; end: number; str: string; item: TextItem }
type Row = { left: Run; right: Run; cells: Run[] }

function byLine(a: Run, b: Run) {
  return b.y - a.y || a.x - b.x
}

function body(runs: Run[]) {
  const sorted = runs.sort(byLine)
  // Some stamps are painted repeatedly, along with clipped copies of
  // underlying words. Remove only exact overlaps at the same baseline.
  const unique = sorted.filter(
    (r, i) =>
      !sorted.some(
        (other, j) =>
          i !== j &&
          Math.abs(r.y - other.y) < 0.001 &&
          other.x <= r.x &&
          other.end >= r.end &&
          other.str.includes(r.str) &&
          (r.str.length < other.str.length || j < i),
      ),
  )
  const stamp = unique.filter((r) => /^FAILED$/i.test(r.str))
  const words = unique.filter((r) => !stamp.includes(r))
  if (words.filter((r) => /^(?:CITY|PARISH|JOINT)$/.test(r.str)).length !== 1)
    return null
  return renderPageItems([...words, ...stamp].map((r) => r.item))
}

function renderRow({ left, right, cells }: Row): string | null {
  const sa = cells.find((r) => r.str === 'SA')
  const ga = cells.find((r) => r.str === 'GA')
  const words = cells.filter((r) => r !== sa && r !== ga)
  if (sa) {
    if (!ga || words.some((r) => r.x < sa.x && r.end > sa.x)) return null
    const general = body(words.filter((r) => r.x < sa.x))
    const separate = body(words.filter((r) => r.x > sa.end))
    if (
      !general ||
      !separate ||
      words.some((r) => r.x >= sa.x && r.x <= sa.end)
    )
      return null
    return `${left.str} ${ga.str}\n${general}\n${sa.str} ${right.str}\n${separate}`
  }
  const text = body(words)
  if (!text) return null
  return [left.str, ga?.str, right.str].filter(Boolean).join(' ') + '\n' + text
}

export function renderAmendments(
  items: TextItem[],
  width: number,
): string | null {
  const runs = items
    .filter((item) => item.str.trim())
    .map((item) => ({
      item,
      str: item.str.trim(),
      x: Number(item.transform[4]),
      y: Number(item.transform[5]),
      end: Number(item.transform[4]) + item.width,
    }))
  if (
    runs.length > 1_000 ||
    runs.some(
      (r) =>
        !Number.isFinite(r.x + r.y + r.end) ||
        r.item.dir !== 'ltr' ||
        r.item.transform[1] !== 0 ||
        r.item.transform[2] !== 0,
    )
  )
    return null
  const numbers = runs.filter((r) => /^\d{1,3}$/.test(r.str)).sort(byLine)
  const left = numbers.filter((r) => r.x < width * 0.16)
  const right = numbers.filter((r) => r.x > width * 0.84)
  if (left.length < 2 || left.length !== right.length) return null
  const rows: Row[] = []
  for (const [i, mark] of left.entries()) {
    if (
      mark.str !== right[i].str ||
      Math.abs(mark.y - right[i].y) > 1 ||
      (i > 0 &&
        (Number(mark.str) !== Number(left[i - 1].str) + 1 ||
          left[i - 1].y <= mark.y))
    )
      return null
    rows.push({ left: mark, right: right[i], cells: [] })
  }
  const top = left[0].y + (left[0].y - left[1].y) / 2
  const last = left.length - 1
  const bottom = left[last].y - (left[last - 1].y - left[last].y) / 2
  const header: TextItem[] = []
  for (const run of runs) {
    if (left.includes(run) || right.includes(run)) continue
    if (run.y > top || run.y < bottom) {
      header.push(run.item)
      continue
    }
    const nearest = rows.reduce((a, b) =>
      Math.abs(run.y - a.left.y) <= Math.abs(run.y - b.left.y) ? a : b,
    )
    nearest.cells.push(run)
  }
  const text = rows.map(renderRow)
  if (text.includes(null)) return null
  return [renderPageItems(header), ...text].join('\n')
}
