import { docketOutline } from './segmentsDocket'
import { bondAttachments } from './segmentsBond'
import { bossierAgenda } from './segmentsBossier'
import { planningCommission } from './segmentsPlanning'
import { consentReferences, meetingHeader } from './segmentsWeb'
import {
  boundary,
  metroProceedings,
  schoolBudget,
  schoolAnnex,
  printedAnnex,
  onBasePacket,
  financialBook,
} from './segmentsReports'
import type { Boundary, PacketPage, PacketSpan } from './segments'

// Only printed boundaries stop a motion. A page break, a date, a dollar
// amount, a citation to an earlier docket or a repeated number cannot.
// A Plaquemines heading spells RESOULUTION with spaced capitals. Keep
// the original wording in the evidence, including that extra U.
const record =
  /^(ORDINANCE|RESOLUTION|R E S O (?:U )?L U T I O N|MOTION)\s+(?:NO\.?|NUMBER|#)\s*([A-Z]?[- ]?\d[\d,-]*(?: OF \d{4})?)(?=$|:| - )/i
const heading =
  /^(?:(?:THE FOLLOWING )?(?:ITEMS?|MATTERS?) (?:WERE )?(?:DEFERRED|WITHDRAWN|REMOVED|CANCELLED|POSTPONED)|(?:REGULAR|CONSENT|AMENDED|SUPPLEMENTAL) AGENDA|PUBLIC HEARINGS?|ADOPTIONS|INTRODUCTIONS|RESOLUTIONS|NEW BUSINESS|OLD BUSINESS|SPECIAL ORDERS OF BUSINESS|ESTIMATED?|(?:ITEM|DESCRIPTION|PROJECT|PURPOSE) (?:NAME |NO\. |DESCRIPTION )?(?:ESTIMATED?|AMOUNT|BUDGET|ACTUAL|COST)(?: .*)?)[:.]?$/i
const numbered = /^(\d{1,3}(?:\.\d{1,3})?)[.)]\s+(\S.*)$/
const letter = /^([a-zA-Z])[.)]\s+(.+)$/
const bullet = /^[•\uF0B7]\s+(\d{1,3}[a-z]\d{0,3})\s*[,.)-]/i
const section = /^[IVXLCDM]{2,8}\.\s+[^a-z]{3,}$/
const topic =
  /^(?:Council Member|Commissioner)\s+.{1,80}? moved to agenda item ([\da-z.()]+)/i

type Label = {
  label: string
  kind?: Boundary['kind']
  heading?: boolean
  subitem?: boolean
}

// Multiple numbering systems often occur on one page (for example an
// ordinance followed by a numbered list inside its body). Give the body's
// own item convention precedence over generic numbered lines.
function labelAt(
  line: string,
  next: string,
  previous: string,
  source: string,
): Label | null {
  if (line.length <= 140 && heading.test(line)) {
    return { label: line, kind: 'context', heading: true }
  }
  if (source === 'calcasieu-jury-packets') {
    const motion = /^(\d{1,3}\.[A-Z])\.?(?: +|$)/.exec(line)
    if (motion) return { label: motion[1] }
    if (/^\d{1,3}\. [A-Z][A-Za-z &]{1,90}$/.test(line)) {
      return { label: line, kind: 'context', heading: true }
    }
  }
  if (source === 'orleans-swbno-records') {
    if (
      /^(?:ACTION ITEMS|INFORMATION ITEMS|EXECUTIVE SESSION|CORRESPONDING RESOLUTIONS|PUBLIC COMMENTS)$/.test(
        line,
      )
    )
      return { label: line, kind: 'context', heading: true }
    const resolution = /^(?:[-•] +)?Resolution +\((R-\d{1,4}-\d{4})\)/i.exec(
      line,
    )
    if (resolution) return { label: resolution[1] }
    if (
      /^[-•] +(?:Appointment|Approval|Confirmation|Award|Ratification|Authorization|Adoption) of /i.test(
        line,
      )
    )
      return { label: line.slice(2, 92) }
  }
  if (source === 'vermilion-school-documents') {
    if (/^On motion of /i.test(line)) return { label: 'Board motion' }
    if (/^Approved +[a-z]/i.test(line)) return { label: line.slice(0, 88) }
    if (
      /^(?:The Board received|Personnel Department:|APPOINTMENTS|RESIGNATIONS|RETIREMENT|TRANSFERS|CONTRACTS)\b/i.test(
        line,
      )
    )
      return { label: line.slice(0, 80), kind: 'context' }
  }
  const exhibit = /^(Ex\.\s*\d{1,4}[a-z]?)\b/i.exec(line)
  if (exhibit) return { label: exhibit[1] }
  if (
    source === 'lpsc' &&
    /^[-•]\s+(?:Discussion and )?possible vote/i.test(line)
  ) {
    return { label: line.slice(0, 90) }
  }

  if (source.includes('ascension-') && source.endsWith('-packets')) {
    const parent = /^\((\d{1,3})\)\s+/.exec(line)
    if (parent) return { label: parent[1] }
  }
  if (
    source === 'vermilion-twin-parish-port' &&
    /^(?:MOTION|DISCUSSION):/i.test(line)
  ) {
    return { label: line.slice(0, 90) }
  }
  const moved = topic.exec(line)
  if (moved) return { label: `Agenda Item ${moved[1]}` }
  const withdrawal = bullet.exec(line)
  if (withdrawal) return { label: withdrawal[1], subitem: true }
  if (/^[•\uF0B7]\s+District \d+ update/i.test(line)) {
    return { label: line.slice(2, 90), subitem: true }
  }
  const offer =
    /^(?:The following (?:ordinance|resolution) offered and adopted|Agenda Item .{1,12} was offered with changes)[:.]$/i
  if (offer.test(line) && record.test(next)) return { label: next.slice(0, 90) }
  const official = record.exec(line)
  if (official) return offer.test(previous) ? null : { label: official[0] }
  if (/^MOTION TO ADOPT CONSENT AGENDA\b/i.test(line))
    return { label: line.slice(0, 90) }

  const item =
    /^((?:Agenda\s+)?Item\s*(?:No\.?\s*)?#?\s*\d{1,3}(?:[a-z]\d*)?(?:\(\w+\))?|#\d{1,3}[a-z]?)\b/i.exec(
      line,
    )
  if (
    item &&
    (!item[1].startsWith('#') ||
      source === 'st-bernard-parish' ||
      /^#\d{1,3}(?:$|\s+(?:On motion|Request|Approve|Consider|Hearing|Ordinance)\b)/i.test(
        line,
      ))
  ) {
    return { label: item[1] }
  }
  if (source === 'bossier-city') {
    if (/^Agenda item called\b/i.test(line)) return { label: line.slice(0, 90) }
    if (
      /^By: /i.test(line) &&
      /^Motion to (?:introduce|approve (?:minutes|agenda))\b/i.test(next)
    ) {
      return { label: next.slice(0, 90) }
    }
    // Numbered paragraphs inside an engrossed ordinance are not motions.
    if (/^\d+\. See attachment/i.test(line)) return null
  }
  const n = numbered.exec(line)
  if (n) {
    if (/\b(?:Block|Section|District|Highway|No\.)$/i.test(previous))
      return null
    // Legistar embeds numbered lists of filings inside communications.
    if (
      source === 'orleans-parish' &&
      !/^(?:[A-Z]{2,}|E-COMMENT|Meetings? of\b|Executive session\b)/.test(n[2])
    ) {
      return null
    }
    return { label: n[1] }
  }
  const child = letter.exec(line)
  if (
    child &&
    (source !== 'orleans-parish' || /^(?:AMENDMENT|MOTION)\b/.test(child[2]))
  ) {
    return { label: child[1], subitem: true }
  }
  if (section.test(line))
    return { label: line.slice(0, 90), kind: 'context', heading: true }
  return null
}

function opening(pages: PacketPage[], before: Boundary, first = 1) {
  // Carry the issuer and date into review. Never carry a neighboring action
  // as if it were this item's result. Copy whole lines with stored offsets.
  const spans: PacketSpan[] = []
  let remaining = 1_400
  for (const page of pages.slice(first - 1, first + 1)) {
    if (page.number > before.page || page.method === 'blocked') break
    let end = before.page === page.number ? before.start : page.text.length
    const procedural = page.text
      .slice(0, end)
      .search(
        /^(?:ROLL CALL|PLEDGE OF ALLEGIANCE|CEREMONIAL MATTERS|PUBLIC COMMENT RULES|The Prayer and the Pledge)\b/im,
      )
    if (procedural > 0) end = procedural
    if (end > remaining) end = page.text.lastIndexOf('\n', remaining)
    if (end <= 0) break
    spans.push({ page: page.number, start: 0, end, role: 'context' })
    remaining -= end
    if (end < page.text.length) break
  }
  return spans
}

// The adopted budget is a book of departmental schedules followed by an
// ordinance and amendment tables. Treating an initial in a street name or
// every line in a glossary as a motion splits the wrong records.
const chapter =
  /^\d+\nLafayette Consolidated Government\n\d{4} - \d{4} (?:Adopted|Proposed) Budget\n([^\n]{1,140})/i
const amendmentTable = /General Amendments and Separate Amendments/i

function budgetOutline(pages: PacketPage[]) {
  const cuts: Boundary[] = []
  let lastHeading = ''
  let priorTable = false
  for (const page of pages) {
    const { text, number } = page
    if (page.method === 'blocked') {
      cuts.push(boundary(number, page.locator))
      lastHeading = ''
      continue
    }
    if (amendmentTable.test(text)) {
      const rows = [
        ...text.matchAll(
          /^(?:\d{1,3} GA(?: \d{1,3})?|SA \d{1,3}|(\d{1,3}) \1)$/gm,
        ),
      ]
      const header = boundary(number, 'Amendment table')
      header.kind = 'context'
      cuts.push(header)
      for (const row of rows) {
        cuts.push({
          page: number,
          start: row.index,
          label: row[0],
          kind: 'item',
          context: [
            { page: number, start: 0, end: rows[0].index, role: 'context' },
          ],
        })
      }
      priorTable = true
      continue
    }
    const ordinance = /^ORDINANCE NO\. [JCP][OR]-\d{3}-\d{4}$/m.exec(text)
    const name =
      chapter.exec(text)?.[1] ??
      ordinance?.[0] ??
      /^(?:\d+\n)?([^\n]{1,100}\(Dept\. [\d, and]+\))$/m.exec(text)?.[1] ??
      /^\d+\n([^\n]{4,100})$/.exec(text)?.[1]
    if (!lastHeading || priorTable || (name && name !== lastHeading)) {
      const cut = boundary(number, name || page.locator)
      if (ordinance) cut.kind = 'item'
      cuts.push(cut)
      lastHeading = cut.label
    }
    priorTable = false
  }
  return cuts
}

export function outlinePacket(pages: PacketPage[], source: string): Boundary[] {
  if (
    source === 'bossier-school-documents' &&
    pages.length === 2 &&
    pages.every((p) => p.method !== 'blocked') &&
    /\bBid Tabulation\b/i.test(pages[0].text) &&
    /^Recommendation for Acceptance of Bid$/im.test(pages[1].text)
  ) {
    const recommendation = boundary(2, 'Recommendation for Acceptance of Bid')
    recommendation.kind = 'item'
    return [boundary(1, 'Bid Tabulation'), recommendation]
  }
  if (
    source === 'lafayette-parish' &&
    pages.some((p) => chapter.test(p.text) || amendmentTable.test(p.text))
  )
    return budgetOutline(pages)
  const report =
    bondAttachments(pages, source, outlinePacket) ??
    bossierAgenda(pages, source, outlinePacket) ??
    planningCommission(pages, source) ??
    docketOutline(pages, source) ??
    metroProceedings(pages, source) ??
    schoolBudget(pages, source) ??
    onBasePacket(pages, source) ??
    financialBook(pages, source)
  if (report) return report
  const cuts: Boundary[] = [boundary(1, 'Record')]
  let title: PacketSpan[] | undefined
  let subject: PacketSpan | undefined
  let group: PacketSpan | undefined
  let top = ''
  let child = ''
  let nested = 0
  let subheading: PacketSpan | undefined
  const attachments = new Map<number, PacketSpan>()
  let previous = ''
  let interrupted = false
  let insideAttachment = false
  let recordStart = 1
  let ascensionLink: PacketSpan | undefined
  const ascensionPacket =
    source.includes('ascension-') && source.endsWith('-packets')
  let attachedMinutes = false
  let priorAnnex = ''
  const header = meetingHeader(pages, source)
  const consent = consentReferences(pages, source)
  let fund = ''
  const boardAttachments =
    source.endsWith('school-board') || source === 'ebr-school-agendas'
  const printedIndex =
    boardAttachments &&
    /\nPage\n/.test(pages[0].text) &&
    /Page 1 of \d+/.test(pages[0].text)
  function add(cut: Boundary) {
    const last = cuts[cuts.length - 1]
    if (last.page === cut.page && last.start === cut.start) cuts.pop()
    cuts.push(cut)
  }

  for (const page of pages) {
    const number = page.number
    if (page.method === 'blocked') {
      // A missing continuation can contain the tally. Hold the preceding
      // boundary too, even if all of its own text can be read.
      if (!interrupted) {
        cuts[cuts.length - 1].context.push({
          page: number,
          start: 0,
          end: 0,
          role: 'context',
        })
      }
      add(boundary(number, page.locator))
      interrupted = true
      previous = ''
      group = subject = undefined
      top = child = ''
      continue
    }
    // Links in a Diligent agenda can precede a check register, a bid
    // sheet or a scanned recommendation. "2. Amite" on a stamped
    // address is not another motion. Keep the printed page range intact.
    if (
      ascensionPacket &&
      /^Description:\s+/.test(page.text) &&
      /\nATTACHMENTS:/i.test(page.text)
    ) {
      const end = page.text.search(/\nATTACHMENTS:/i)
      ascensionLink =
        end <= 950
          ? { page: number, start: 0, end, role: 'context' }
          : undefined
      const cut = boundary(number, page.text.split('\n')[0].slice(0, 90))
      cut.kind = 'item'
      cut.context.push(...(title ?? []))
      if (interrupted)
        cut.context.push({
          page: number - 1,
          start: 0,
          end: 0,
          role: 'context',
        })
      add(cut)
      interrupted = false
      insideAttachment = false
      continue
    }
    if (
      ascensionPacket &&
      /^PROFESSIONAL SERVICES CONTRACT\s*\|/.test(page.text)
    ) {
      if (
        !insideAttachment ||
        /\n(?:Renewal of\n)?MASTER CONTRACT\b/.test(page.text.slice(0, 240))
      ) {
        const cut = boundary(number, page.text.split('\n')[0].slice(0, 90))
        if (ascensionLink) cut.context.push(ascensionLink)
        add(cut)
      }
      insideAttachment = true
    }
    if (ascensionLink?.page === number - 1) {
      const cut = boundary(number, 'Attachment on ' + page.locator)
      cut.context.push(ascensionLink)
      add(cut)
    }
    if (source === 'jlcb') {
      const ba = /^LEGISLATIVE FISCAL OFFICE\nANALYSIS OF BA-7 REQUEST/.test(
        page.text,
      )
        ? /^AGENDA NO\.: \d+/m.exec(page.text)?.[0]
        : undefined
      if (
        ba ||
        /^STATE OF LOUISIANA\n[^\n]+\nREQUEST FOR MID-YEAR BUDGET ADJUSTMENT/.test(
          page.text,
        )
      ) {
        const cut = boundary(number, ba ?? page.locator)
        if (ba) cut.kind = 'item'
        add(cut)
        insideAttachment = true
      } else if (
        !/^(?:STATE OF LOUISIANA|LEGISLATIVE FISCAL OFFICE)/.test(page.text)
      )
        insideAttachment = false
    }
    if (source === 'vermilion-twin-parish-port') {
      if (/^TWIN PARISH PORT MEETING\b/.test(page.text)) {
        recordStart = number
        title = undefined
        group = subject = undefined
        top = child = ''
        add(boundary(number, 'Meeting minutes'))
      }
      if (
        /^(?:Actual Budget over Budget|Jan 20\d\d Feb 20\d\d|Twin Parish Port District\n|REPORT TO: TWIN PARISH PORT)/.test(
          page.text,
        )
      ) {
        insideAttachment = true
        add(boundary(number, page.locator))
      }
    }
    const attachment = attachments.get(number)
    if (source === 'orleans-swbno-records') {
      const banner = page.text.split('\n').slice(0, 4).join('\n')
      if (
        banner.length < 420 &&
        /^1\|PAGE\n(?:SPECIAL)?BOARDOFDIRECTORS[’']?MEETING\n/i.test(
          banner.replace(/ /g, ''),
        )
      ) {
        insideAttachment = false
        title = [
          { page: number, start: 0, end: banner.length, role: 'context' },
        ]
        subject = group = undefined
        previous = top = child = ''
        priorAnnex = ''
        recordStart = number
        add(boundary(number, 'Board minutes'))
      }
    }
    const printed = printedAnnex(page, source, pages[number - 2])
    if (printed && (printed.label !== priorAnnex || interrupted)) {
      const cut = boundary(number, printed.label)
      if (printed.action) cut.kind = 'item'
      if (interrupted)
        cut.context.push({
          page: number - 1,
          start: 0,
          end: 0,
          role: 'context',
        })
      add(cut)
      priorAnnex = printed.label
      insideAttachment = true
      interrupted = false
    }
    // SWBNO puts a printed certificate of adoption on proposed
    // resolutions. An unsigned one can appear even when the vote failed.
    // The recitals still state the scope, price and qualifiers.
    if (
      source === 'orleans-swbno-records' &&
      printed?.action &&
      /^_{10,}[ \t]*$/m.test(page.text) &&
      /do hereby certify[\s\S]{0,250}\bResolution adopted\b/i.test(page.text)
    ) {
      const clause = /^NOW,? THEREFORE,? BE IT (?:FURTHER )?RESOLVED\b/im.exec(
        page.text,
      )
      if (clause) {
        const form = boundary(
          number,
          printed.label + ' Proposed action and certificate',
        )
        form.start = clause.index
        form.issues = ['signature_requires_review']
        add(form)
      } else {
        const cut = cuts[cuts.length - 1]
        cut.issues = [...(cut.issues ?? []), 'signature_requires_review']
      }
    }
    if (source === 'calcasieu-school-board') {
      const annex = schoolAnnex(page)
      if (annex && (annex.label !== priorAnnex || !annex.minutes)) {
        const cut = boundary(number, annex.label)
        if (interrupted)
          cut.context.push({
            page: number - 1,
            start: 0,
            end: 0,
            role: 'context',
          })
        add(cut)
        interrupted = false
        priorAnnex = annex.label
        recordStart = number
        previous = top = child = ''
        title = group = subject = undefined
        insideAttachment = !annex.minutes
      }
    }
    if (attachment) {
      insideAttachment = true
      attachedMinutes = false
    }
    if (
      boardAttachments &&
      (attachment || attachedMinutes) &&
      /^[^\n]{0,90}Minutes\n(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),/i.test(
        page.text,
      )
    ) {
      insideAttachment = false
      attachedMinutes = true
      recordStart = number
      title = undefined
      group = subject = undefined
      top = child = ''
      if (!attachment) add(boundary(number, page.locator))
    }
    if (
      source === 'tangipahoa-finance-packets' &&
      number >= 2 &&
      /Finance Committee/i.test(pages[0].text)
    ) {
      const name =
        /^TANGIPAHOA PARISH GOVERNMENT\n([^\n]{1,90})/.exec(page.text)?.[1] ??
        /^(?:Revenue Change|FY \d{4}|\d{4} \d{4} Change)/.exec(page.text)?.[0]
      if (!fund || (name && name !== fund)) {
        fund = name ?? page.locator
        add(boundary(number, fund))
      }
      insideAttachment = true
    }
    if (
      source === 'ascension-planning-packets' &&
      /^MOVEMENT SUMMARY\nSite:/.test(page.text)
    ) {
      const study = boundary(number, page.text.split('\n')[1].slice(0, 95))
      add(study)
      insideAttachment = true
    }
    if (
      source === 'st-bernard-parish' &&
      /Parish Government/i.test(page.text.slice(0, 200)) &&
      /^Budget Message[ .…]/i.test(pages[number]?.text ?? '')
    ) {
      add(boundary(number, 'Budget'))
      insideAttachment = true
    }
    // A second record bound into a council packet has its own date and
    // outcomes. Separate it from the blank form to approve those minutes.
    if (
      source === 'st-bernard-parish' &&
      /^(?:OFFICIAL PROCEEDINGS OF|PUBLIC HEARING NOTICE|ACT OF DONATION|(?:CEA:[^\n]+ )?Page 1 of \d+\nCOOPERATIVE ENDEAVOR AGREEMENT|Exhibit "[A-Z]"\nSummary No\.|Account Title Account Type Org Object Project)/i.test(
        page.text,
      )
    ) {
      const cut = boundary(number, page.text.split('\n')[0].slice(0, 90))
      insideAttachment =
        !/^(?:OFFICIAL PROCEEDINGS|PUBLIC HEARING NOTICE)/i.test(page.text)
      if (/^PUBLIC HEARING NOTICE/.test(page.text)) cut.kind = 'item'
      add(cut)
      title = undefined
      previous = ''
      group = subject = undefined
      top = child = ''
    }
    if (
      source === 'st-bernard-parish' &&
      /^#\d+\nEXTRACT OF THE OFFICIAL PROCEEDINGS/.test(page.text)
    ) {
      insideAttachment = false
      title = []
    }

    if (attachment || interrupted || (page.method === 'html' && number > 1)) {
      const cut = boundary(number, page.locator)
      if (interrupted)
        cut.context.push({
          page: number - 1,
          start: 0,
          end: 0,
          role: 'context',
        })
      if (attachment) {
        cut.label = `Attachment on ${page.locator}`
        cut.context.push(...(title ?? []), attachment)
        subject = group = undefined
        top = child = ''
      }
      if (page.method === 'html') {
        if (header) title = header.filter((s) => s.page < number)
        title ??= opening(pages, cut)
        cut.context.push(...title, ...(consent.get(number) ?? []))
      }
      add(cut)
      interrupted = false
    }
    if (insideAttachment) continue
    const lines = page.text.split('\n')
    let offset = 0
    for (const [index, raw] of lines.entries()) {
      const line = raw.trim()
      const start = offset
      offset += raw.length + 1
      if (!line) continue
      // Diligent prints the starting page below the linked filename.
      // Carry just that item's heading to its attachment, never an inferred
      // disposition or an adjacent vote.
      if (
        boardAttachments &&
        !attachedMinutes &&
        /^\d{1,4}$/.test(line) &&
        (/\.pdf\b/i.test(previous) || (printedIndex && /^\d{1,3}$/.test(line)))
      ) {
        const target = Number(line)
        const current = cuts[cuts.length - 1]
        if (target > pages.length) {
          current.issues = ['missing_attachment']
        } else if (target > number && !attachments.has(target)) {
          const body = pages[current.page - 1].text
          const end = body.indexOf('\n', current.start)
          if (end > current.start && end - current.start <= 240) {
            attachments.set(target, {
              page: current.page,
              start: current.start,
              end,
              role: 'context',
            })
          }
        }
      }
      const found: Label | null =
        source === 'ebr-school-agendas' && /^[A-Z]\. [A-Z]/.test(line)
          ? { label: line.slice(0, 90), kind: 'context', heading: true }
          : labelAt(line, lines[index + 1]?.trim() ?? '', previous, source)
      // Vendor and surveyor initials often start a new PDF line.
      if (
        !found ||
        (found.subitem &&
          /^[B-Z]$/.test(found.label) &&
          (!child || child.charCodeAt(0) + 1 !== found.label.charCodeAt(0)))
      ) {
        previous = line
        continue
      }
      const here: PacketSpan = {
        page: number,
        start,
        end: start + raw.length,
        role: 'context',
      }
      const cut: Boundary = {
        page: number,
        start,
        label: found.label,
        kind: found.kind ?? 'item',
        context: [],
      }
      if (!title) {
        title = opening(pages, cut, recordStart)
        if (
          cuts.length === 1 &&
          title.length &&
          title[title.length - 1]?.page === number &&
          title[title.length - 1]?.end === start
        ) {
          cuts[0].kind = 'context'
          cuts[0].label = 'Record heading'
        }
      }
      cut.context.push(...title)
      if (found.heading) {
        subject = here
        group = undefined
        top = child = ''
      } else {
        if (subject) {
          const headingText = pages[subject.page - 1].text.slice(
            subject.start,
            subject.end,
          )
          if (
            !found.subitem &&
            /(?:withdrawn|deferred|cancelled|removed|postponed)/i.test(
              headingText,
            )
          )
            subject = undefined
          else cut.context.push(subject)
        }
        if (found.subitem && /^[a-z]$/i.test(found.label)) {
          child = found.label
          nested = 0
          subheading = raw.length <= 200 ? here : undefined
          cut.label = top + child
          if (group) cut.context.push(group)
        } else if (/^\d{1,3}$/.test(found.label)) {
          if (
            child &&
            Number(found.label) === nested + 1 &&
            source === 'plaquemines-parish'
          ) {
            nested++
            cut.label = top + child + found.label
            if (group) cut.context.push(group)
            if (subheading) cut.context.push(subheading)
          } else {
            top = found.label
            child = ''
            group = raw.length <= 200 ? here : undefined
          }
        } else if (!found.subitem) {
          top = child = ''
          group = subject = undefined
        }
      }
      add(cut)
      previous = line
      // Bound adversarial inputs with thousands of fake headings. The
      // inventory will report an explicit item_limit instead of truncating.
      if (cuts.length > 4_096) return cuts
    }
  }
  return cuts
}
