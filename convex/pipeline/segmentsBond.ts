import type { Boundary, PacketPage, PacketSpan } from './segments'
import { boundary } from './segmentsReports'

const stamp = /\bAgenda[ \t]+Item[ \t]*-?[ \t]*#[ \t]*([1-9]\d{0,2})\b/gi
const adjourn = /^(\d{1,3})\. +Adjourn(?:ment)?\.?[ \t]*$/im
const BEFORE_REF_RE =
  /(?:see|refer to|next|previous|discussed|moved to|under)\s*$/i
const AFTER_HEADING_RE = /^[ \t]+(?:\([A-Z]\d\d-\d+|i[ \t]*$)/
const BOND_AGENDA_RE = /^(?:1\n)?FINAL AGENDA\nSTATE BOND COMMISSION\b/i
const ITEM_NUM_RE = /^\d{1,3}$/

// The commission puts a number in the upper right of each supplement.
// Native extraction often emits that separate text box last. OCR sometimes
// emits it after a title in the first few lines. Do not reorder either text.
function pageNumber(p: PacketPage) {
  stamp.lastIndex = 0
  const hit = stamp.exec(p.text)
  if (!hit) return null
  if (stamp.exec(p.text)) return false
  const before = p.text.slice(0, hit.index)
  const after = p.text.slice(hit.index + hit[0].length)
  const nlBefore = before.lastIndexOf('\n')
  const nlAfter = after.indexOf('\n')
  const beforeLine = nlBefore < 0 ? before : before.slice(nlBefore + 1)
  const afterLine = nlAfter < 0 ? after : after.slice(0, nlAfter)
  if (!beforeLine.trim() && !afterLine.trim() && (!before.trim() || !after.trim()))
    return Number(hit[1])
  const heading =
    (p.method === 'ocr' || p.method === 'blocked') &&
    hit.index < 165 &&
    !BEFORE_REF_RE.test(before) &&
    (!afterLine.trim() || AFTER_HEADING_RE.test(afterLine))
  return heading ? Number(hit[1]) : false
}

export function bondAttachments(
  pages: PacketPage[],
  source: string,
  outline: (pages: PacketPage[], source: string) => Boundary[],
): Boundary[] | null {
  if (
    source !== 'state-bond-commission' ||
    !BOND_AGENDA_RE.test(pages[0].text)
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
  const suppNumbers = supplements.map(pageNumber)
  if (!suppNumbers.some((n) => n !== null)) return null
  const agenda = outline(pages.slice(0, end + 1), source)
  const rows = new Map<number, PacketSpan>()
  const last = adjourn.exec(pages[end].text)!
  for (const cut of agenda) {
    if (cut.kind !== 'item' || !ITEM_NUM_RE.test(cut.label)) continue
    const row = pages[cut.page - 1]
    const nl = row.text.indexOf('\n', cut.start)
    const lineLen = (nl < 0 ? row.text.length : nl) - cut.start
    const num = Number(cut.label)
    if (num !== rows.size + 1 || lineLen > 500) break
    rows.set(num, {
      page: cut.page,
      start: cut.start,
      end: cut.start + lineLen,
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
  for (let i = 0; i < supplements.length; i++) {
    const page = supplements[i]
    const id = suppNumbers[i]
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
