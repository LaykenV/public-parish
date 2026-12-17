import type { Boundary, PacketPage, PacketSpan } from './segments'
import { boundary } from './segmentsReports'

type Row = { label: string; text: string; at: PacketSpan }
type Hearing = Row & { children: Row[]; consentVote?: Row }

// Ascension numbers its planning agenda (12), then prints XII in the
// minutes. Staff conditions use 1., 2., etc. inside a single plat. A new
// condition does not end the hearing or detach its roll call.
export function planningCommission(
  pages: PacketPage[],
  source: string,
): Boundary[] | null {
  if (source !== 'ascension-parish' && source !== 'ascension-planning')
    return null
  const title =
    /^PLANNING COMMISSION(?: MEETING)?\n[A-Z][a-z]+ \d{1,2}, \d{4}[^\n]{0,60}$/m.exec(
      pages[0].text,
    )
  if (!title) return null
  const context: PacketSpan = {
    page: 1,
    start: title.index,
    end: title.index + title[0].length,
    role: 'context',
  }
  const sections: Hearing[] = []
  let adjourn = 0
  for (const p of pages) {
    if (p.method === 'blocked') return null
    let offset = 0
    for (const line of p.text.split('\n')) {
      const start = offset
      offset += line.length + 1
      const at: PacketSpan = {
        page: p.number,
        start,
        end: start + line.length,
        role: 'context',
      }
      const top = /^(?:\((\d{1,2})\)|([IVXL]{1,6})\.) +(.+)$/.exec(line)
      if (top) {
        sections.push({
          label: top[1] || top[2],
          text: top[3],
          at,
          children: [],
        })
        if (/^Adjourn(?:ment)?\b/i.test(top[3])) {
          adjourn = p.number
          break
        }
        continue
      }
      const group = sections.at(-1)
      if (!group) continue
      const child = /^([A-Z])\. +(.+)$/.exec(line)
      if (child && child[1] === String.fromCharCode(65 + group.children.length))
        group.children.push({
          label: group.label + '.' + child[1],
          text: child[2],
          at,
        })
      if (
        /^Consent Agenda\b/i.test(group.text) &&
        /^Commission Action:/i.test(line)
      )
        group.consentVote = {
          label: group.label + ' Consent vote',
          text: line,
          at,
        }
    }
    if (adjourn) break
  }
  if (
    !adjourn ||
    !sections.length ||
    !/^Call(?:ed)? to Order/i.test(sections[0].text)
  )
    return null
  const opening = boundary(1, 'Record heading')
  opening.kind = 'context'
  const cuts: Boundary[] = [opening]
  function add(row: Row, group?: Hearing) {
    const cut = boundary(row.at.page, row.label)
    cut.start = row.at.start
    cut.kind = 'item'
    cut.context.push(context)
    if (group && group.at.end - group.at.start <= 480)
      cut.context.push(group.at)
    cuts.push(cut)
    return cut
  }
  for (const group of sections) {
    const first = group.children[0]
    // With exactly one printed member both lines identify the action.
    // A multi-member hearing must keep the heading as context only.
    if (
      group.children.length === 1 &&
      /^Public Hearing to Approve or Deny the Following (?:Preliminary Plats?|Family Partitions?):$/i.test(
        group.text,
      ) &&
      group.at.page === first.at.page &&
      first.at.start === group.at.end + 1
    ) {
      add({ ...group, label: first.label })
      continue
    }
    const section = add(group)
    if (group.children.length) section.kind = 'context'
    for (const member of group.children) add(member, group)
    if (group.consentVote) add(group.consentVote, group)
  }
  // Subdivision status sheets and correspondence follow the adjournment.
  // Neither the tally nor the agenda date can establish their contents.
  for (const page of pages.slice(adjourn))
    cuts.push(boundary(page.number, page.locator))
  return cuts
}
