import type { PacketPage, PacketSpan } from './segments'

// Diligent starts with its toolbar. Hammond starts with the site's
// navigation. The issuer and meeting date are in later printed sections.
export function meetingHeader(pages: PacketPage[], source: string) {
  if (pages[0].method !== 'html') return null
  const school =
    source.endsWith('-school-documents') &&
    /^Split-screen \/ Notes$/.test(pages[0].text)
  const hammond = source === 'hammond-council'
  if (!school && !hammond) return null
  const spans: PacketSpan[] = []
  for (const p of pages.slice(1, 5)) {
    if (p.method !== 'html') break
    const part = p.text.split('\n').slice(0, 2).join('\n')
    if (part.length > 400) continue
    if (hammond && !/^Hammond City Council Agenda\b/i.test(part)) continue
    if (
      school &&
      !/\b(?:Meeting|Board|Agenda|Minutes|Revised)\b|\b20\d\d\b/i.test(part)
    )
      continue
    spans.push({ page: p.number, start: 0, end: part.length, role: 'context' })
    if (/\b20\d\d\b/.test(part)) return spans
  }
  return null
}

// A single vote is followed by numbered sections. Keep that original
// vote (including its exclusion) as context for the remaining members.
// Do not turn a consent heading into a primary citation or apply its
// tally to the later substitute motion.
export function consentReferences(pages: PacketPage[], source: string) {
  const result = new Map<number, PacketSpan[]>()
  if (source !== 'ebr-school-documents' || pages[0].method !== 'html')
    return result
  for (const [index, group] of pages.entries()) {
    if (pages[index - 1]?.text !== 'Consent Agenda' || group.text.length > 1100)
      continue
    const excluded =
      /^The following items are approved as part of the Consent Agenda, excluding item #(\d{1,2}) \([^#\n]+\n/.exec(
        group.text,
      )
    if (!excluded || !/\nMotion Carries \d+-\d+\n1\.$/.test(group.text))
      continue
    const vote: PacketSpan = {
      page: group.number,
      start: 0,
      end: group.text.lastIndexOf('\n'),
      role: 'context',
    }
    for (let n = 1; n <= 60 && index + n < pages.length; n++) {
      const prev = pages[index + n - 1],
        member = pages[index + n]
      const marker = n + '.'
      if (member.method !== 'html' || !prev.text.endsWith('\n' + marker)) break
      if (n === Number(excluded[1])) continue
      result.set(member.number, [
        vote,
        {
          page: prev.number,
          start: prev.text.length - marker.length,
          end: prev.text.length,
          role: 'context',
        },
      ])
    }
  }
  return result
}
