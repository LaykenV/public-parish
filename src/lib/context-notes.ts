import type { PublicReceipt } from './types'

// "How this works in Louisiana" notes for receipts about a process that
// comes up again and again. Each note is fixed copy, written and checked by
// hand, and code picks it with plain text rules. No model writes these. A
// note explains the process in general; it never says anything about the
// receipt itself, so it cannot contradict the record.

export type ContextNote = {
  key: 'itep' | 'lpsc' | 'lla' | 'jlcb' | 'cpra' | 'local'
  title: string
  paragraphs: Array<string>
  source?: { label: string; href: string }
}

export const CONTEXT_NOTES: Record<ContextNote['key'], ContextNote> = {
  itep: {
    key: 'itep',
    title: 'Industrial tax breaks (ITEP)',
    paragraphs: [
      'The Industrial Tax Exemption Program, or ITEP, lets a manufacturer skip part of the local property tax on a new plant or new equipment for a set number of years. The break is capped at 80% of that tax.',
      'The state Board of Commerce and Industry votes on each request. Under the governor’s current rules, a local ITEP committee in the parish then has 45 days to accept or reject it. If the committee does not act in time, the state counts the request as accepted.',
      'Property taxes pay for parish government, schools, and the sheriff, so an exemption means that money is not collected.',
    ],
    source: {
      label: 'Executive order JML 25-033',
      href: 'https://www.doa.la.gov/media/3f1iqyiw/jml-25-033-amended-and-restated-conditions-for-industrial-tax-exemption-program.pdf',
    },
  },
  lpsc: {
    key: 'lpsc',
    title: 'Utility rates (LPSC)',
    paragraphs: [
      'The Louisiana Public Service Commission is five elected commissioners. It sets what private electric, gas, and water utilities such as Entergy, Cleco, and SWEPCO can charge.',
      'A utility asks the Commission for a rate change. After a review and hearings, the Commission can approve it, change it, or turn it down. What it approves shows up on customers’ monthly bills.',
      'In New Orleans, the City Council regulates Entergy New Orleans instead.',
    ],
    source: { label: 'lpsc.louisiana.gov', href: 'https://lpsc.louisiana.gov' },
  },
  lla: {
    key: 'lla',
    title: 'State audits (LLA)',
    paragraphs: [
      'The Louisiana Legislative Auditor checks how state agencies and local governments handle public money.',
      'A finding is a problem the auditor documents, such as money that cannot be accounted for or rules that were not followed. The agency gets to answer in writing, and its answer is printed with the report, usually with a plan to fix the problem.',
      'When an audit points to a possible crime, the auditor can send it to a district attorney.',
    ],
    source: { label: 'lla.la.gov', href: 'https://www.lla.la.gov' },
  },
  jlcb: {
    key: 'jlcb',
    title: 'Budget changes between sessions (JLCB)',
    paragraphs: [
      'The Joint Legislative Committee on the Budget is a group of state House and Senate members.',
      'Between legislative sessions, it reviews requests from state agencies to change their budgets and approves some large state contracts. That lets money move without the full Legislature voting again.',
    ],
    source: { label: 'legis.la.gov', href: 'https://www.legis.la.gov' },
  },
  cpra: {
    key: 'cpra',
    title: 'Coast and drainage projects (CPRA)',
    paragraphs: [
      'The Coastal Protection and Restoration Authority, or CPRA, runs Louisiana’s coastal restoration and hurricane protection work. Its projects follow the Coastal Master Plan and an annual plan the Legislature approves each year.',
      'Much of the money comes from offshore oil and gas revenue, settlements from the 2010 Deepwater Horizon oil spill, and federal grants. Local drainage is usually paid for by the parish or a drainage district, often from a property tax set aside for it.',
    ],
    source: { label: 'coastal.la.gov', href: 'https://coastal.la.gov' },
  },
  local: {
    key: 'local',
    title: 'Local budgets and ordinances',
    paragraphs: [
      'A proposed budget or ordinance is a plan the council has not voted on yet. Louisiana law calls for a public hearing before a parish or city budget is adopted, and anyone can speak.',
      'Once adopted, the budget sets how much the parish or city can spend on roads, drainage, police, and other services. A new property tax, called a millage, needs voters to approve it.',
    ],
  },
}

const has = (text: string, pattern: RegExp) => pattern.test(text)

// The one note a receipt gets, or null. The first rule that matches wins,
// so a specific process beats the general local one.
export function contextNoteFor(
  receipt: Pick<
    PublicReceipt,
    | 'sourceName'
    | 'category'
    | 'jurisdictionSlug'
    | 'headline'
    | 'plainEnglishSummary'
    | 'tldrBullets'
    | 'moneyImpact'
  >,
): ContextNote | null {
  const source = receipt.sourceName
  const text = [
    receipt.headline,
    receipt.plainEnglishSummary ?? '',
    ...receipt.tldrBullets,
    receipt.moneyImpact.summary,
  ].join('\n')
  const both = `${source}\n${text}`

  if (
    has(both, /\bITEP\b|Industrial Tax Exemption/i) ||
    (has(source, /Commerce and Industry/i) && receipt.category === 'tax_breaks')
  ) {
    return CONTEXT_NOTES.itep
  }
  if (has(both, /Public Service Commission|\bLPSC\b/i)) {
    return CONTEXT_NOTES.lpsc
  }
  if (has(both, /Legislative Auditor|\bLLA\b/)) return CONTEXT_NOTES.lla
  if (has(both, /Joint Legislative Committee on the Budget|\bJLCB\b/)) {
    return CONTEXT_NOTES.jlcb
  }
  if (
    has(both, /Coastal Protection and Restoration|\bCPRA\b/) ||
    receipt.category === 'coastal_infra'
  ) {
    return CONTEXT_NOTES.cpra
  }
  if (
    receipt.jurisdictionSlug !== 'louisiana' &&
    has(text, /\b(budget|ordinance|millage)s?\b/i)
  ) {
    return CONTEXT_NOTES.local
  }
  return null
}
