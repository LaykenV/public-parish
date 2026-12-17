import type { Boundary, PacketPage, PacketSpan } from './segments'
import { boundary } from './segmentsReports'

const stamp = /\bAgenda[ \t]+Item[ \t]*-?[ \t]*#[ \t]*([1-9]\d{0,2})\b/gi
const adjourn = /^(\d{1,3})\. +Adjourn(?:ment)?\.?[ \t]*$/im

// The commission puts a number in the upper right of each supplement.
// Native extraction often emits that separate text box last. OCR sometimes
// emits it after a title in the first few lines. Do not reorder either text.
function pageNumber(p: PacketPage) {
  const hits = [...p.text.matchAll(stamp)]
  if (!hits.length) return null
  if (hits.length !== 1) return false
  const hit = hits[0]
  const before = p.text.slice(0, hit.index)
  const after = p.text.slice(hit.index + hit[0].length)
  const isolated =
    !(before.split('\n').pop() ?? '').trim() && !after.split('\n')[0].trim()
  if (isolated && (!before.trim() || !after.trim())) return Number(hit[1])
  const heading =
    (p.method === 'ocr' || p.method === 'blocked') &&
    hit.index < 165 &&
    !/(?:see|refer to|next|previous|discussed|moved to|under)\s*$/i.test(
      before,
    ) &&
    (!after.split('\n')[0].trim() ||
      /^[ \t]+(?:\([A-Z]\d\d-\d+|i[ \t]*$)/.test(after.split('\n')[0]))
  return heading ? Number(hit[1]) : false
}

export function bondAttachments(
  pages: PacketPage[],
  source: string,
  outline: (pages: PacketPage[], source: string) => Boundary[],
): Boundary[] | null {
  if (
    source !== 'state-bond-commission' ||
    !/^(?:1\n)?FINAL AGENDA\nSTATE BOND COMMISSION\b/i.test(pages[0].text)
  )
    return null
  const end = pages.findIndex((p) => adjourn.test(p.text))
  if (end < 0) {
    if (!pages.some((p) => pageNumber(p) !== null)) return null
    return pages.map((p) => ({
      ...boundary(p.number, p.locator),
      issues: ['ambiguous_attachment'],
    }))
  }
  if (end === pages.length - 1) return null
  const supplements = pages.slice(end + 1)
  if (!supplements.some((p) => pageNumber(p) !== null)) return null
  const agenda = outline(pages.slice(0, end + 1), source)
  const rows = new Map<number, PacketSpan>()
  const last = adjourn.exec(pages[end].text)!
  for (const cut of agenda) {
    if (cut.kind !== 'item' || !/^\d{1,3}$/.test(cut.label)) continue
    const row = pages[cut.page - 1]
    const line = row.text.slice(cut.start).split('\n')[0]
    if (Number(cut.label) !== rows.size + 1 || line.length > 500) break
    rows.set(Number(cut.label), {
      page: cut.page,
      start: cut.start,
      end: cut.start + line.length,
      role: 'context',
    })
  }
  const trusted =
    rows.size === Number(last[1]) &&
    !pages.slice(0, end + 1).some((p) => p.method === 'blocked')
  const foot = last.index + last[0].length
  if (pages[end].text.slice(foot).trim()) {
    agenda.push({
      ...boundary(end + 1, 'Meeting notices'),
      start: foot,
      kind: 'context',
    })
  }
  let prior: number | undefined
  let greatest = 0
  for (const page of supplements) {
    const id = pageNumber(page)
    if (!trusted || !id || !rows.has(id) || id < greatest) {
      const loose = boundary(
        page.number,
        'Unnumbered attachment, page ' + page.number,
      )
      // Unstamped exhibits carry no inherited number, vote or agenda quote.
      // A conflicting printed identifier must also pass manual review.
      if (!trusted || id !== null || page.method === 'blocked')
        loose.issues = ['ambiguous_attachment']
      agenda.push(loose)
      prior = undefined
      continue
    }
    if (id !== prior || page.method === 'blocked') {
      const cut = boundary(page.number, 'Agenda Item # ' + id)
      cut.context = [rows.get(id)!]
      agenda.push(cut)
    }
    prior = page.method === 'blocked' ? undefined : id
    greatest = id
  }
  return agenda
}
