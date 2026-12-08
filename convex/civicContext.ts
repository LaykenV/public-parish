import type { JurisdictionSlug, ReceiptCategory } from './validators'

// "How this works in Louisiana" notes for processes that come up again and
// again. Each note is fixed copy, written and checked by hand, and code
// picks it with plain text rules. No model writes these. A note explains
// the process in general; it never says anything about one receipt, so it
// cannot contradict the record.
//
// Receipt pages show one note under the record (contextNoteFor). Ask hands
// the notes that fit a question to the model as CIVIC CONTEXT
// (civicNotesFor), so it can explain the process without a filing on file.

export type ContextNoteKey =
  | 'itep'
  | 'lpsc'
  | 'lla'
  | 'jlcb'
  | 'cpra'
  | 'roads'
  | 'local'
  | 'open_meetings'

export type ContextNote = {
  key: ContextNoteKey
  title: string
  paragraphs: Array<string>
  source?: { label: string; href: string }
}

export const CONTEXT_NOTES: Record<ContextNoteKey, ContextNote> = {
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
  roads: {
    key: 'roads',
    title: 'Roads and local public works',
    paragraphs: [
      'Parish roads, city streets, local bridges, and sidewalks are the job of the parish council or police jury, or the city council. State highways belong to the Louisiana Department of Transportation and Development, or DOTD.',
      'Larger paving and public works jobs go out for bids under Louisiana’s Public Bid Law. The parish or city advertises the job, opens sealed bids in public, and must award it to the lowest responsible and responsive bidder. The council or police jury approves the contract at a public meeting.',
      'Local road money usually comes from a parish or city sales tax or property tax set aside for roads, plus state gas tax money sent to each parish through the Parish Transportation Fund.',
    ],
    source: {
      label: 'La. R.S. 38:2212 (Public Bid Law)',
      href: 'https://legis.la.gov/Legis/Law.aspx?d=94916',
    },
  },
  local: {
    key: 'local',
    title: 'Local budgets and ordinances',
    paragraphs: [
      'A proposed budget or ordinance is a plan the council has not voted on yet. Louisiana law calls for a public hearing before a parish or city budget is adopted, and anyone can speak.',
      'Once adopted, the budget sets how much the parish or city can spend on roads, drainage, police, and other services. A new property tax, called a millage, needs voters to approve it.',
    ],
  },
  open_meetings: {
    key: 'open_meetings',
    title: 'Speaking at public meetings',
    paragraphs: [
      'Louisiana’s Open Meetings Law says meetings of public bodies, such as parish councils, police juries, school boards, and state boards, are open to the public.',
      'Before a public body votes on an agenda item, it must let the public comment. School boards follow their own section of the law with the same idea. A body can set reasonable rules, such as a time limit or a sign-up card.',
      'A public body must post notice of a meeting, with its agenda, at least 24 hours ahead, not counting weekends and holidays. Agendas are usually on the body’s website or posted at its office.',
    ],
    source: {
      label: 'La. R.S. 42:14',
      href: 'https://legis.la.gov/Legis/Law.aspx?d=99481',
    },
  },
}

const has = (text: string, pattern: RegExp) => pattern.test(text)

const COASTAL =
  /Coastal Protection|\bCPRA\b|\bcoast(al)?\b|\blevees?\b|\bdrainage\b|\bflood(s|ed|ing|wall|walls)?\b|\bhurricanes?\b|\bmarsh(es)?\b/i
const ROADS =
  /\broads?\b|\bstreets?\b|\bpav(e|ed|ing)\b|\basphalt\b|\bresurfac(e|ed|ing)\b|\bbridges?\b|\bhighways?\b|\bsidewalks?\b|\btraffic\b|\bpublic works\b/i

export type NoteSubject = {
  sourceName: string
  category: ReceiptCategory
  jurisdictionSlug: JurisdictionSlug
  headline: string
  plainEnglishSummary?: string | null
  tldrBullets: Array<string>
  moneyImpact: { summary: string }
}

// The one note a receipt page shows, or null. The first rule that matches
// wins, so a specific process beats the general local one.
export function contextNoteFor(receipt: NoteSubject): ContextNote | null {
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
  // The coastal_infra category also holds road and bridge work, so the
  // category alone does not pick the CPRA note. The words do.
  if (has(both, COASTAL)) return CONTEXT_NOTES.cpra
  if (has(both, ROADS)) return CONTEXT_NOTES.roads
  if (
    receipt.jurisdictionSlug !== 'louisiana' &&
    has(text, /\b(budget|ordinance|millage)s?\b/i)
  ) {
    return CONTEXT_NOTES.local
  }
  return null
}

// The most notes one Ask question reads.
export const MAX_CIVIC_NOTES = 3

// Words that tie a question or a record to each note. Order breaks ties.
// Company names stay out: an Entergy tax break is not a rate case.
const NOTE_CUES: Array<[ContextNoteKey, RegExp, ReceiptCategory | null]> = [
  [
    'itep',
    /\bITEP\b|Industrial Tax Exemption|tax (break|exemption|abatement|relief)s?|ad valorem|Board of Commerce|deemed accepted/i,
    'tax_breaks',
  ],
  [
    'lpsc',
    /Public Service Commission|\bLPSC\b|\butilit(y|ies)\b|electric|rate (case|hike|increase|change)s?/i,
    'utilities',
  ],
  ['lla', /Legislative Auditor|\bLLA\b|\baudit(s|or|ors)?\b/i, 'audit_waste'],
  ['jlcb', /Joint Legislative Committee|\bJLCB\b/i, null],
  // coastal_infra holds both coast and road work, so neither note claims
  // the category. The words decide.
  ['cpra', COASTAL, null],
  ['roads', ROADS, null],
  [
    'local',
    /\b(budget|ordinance|millage)s?\b|property tax|parish council|city council|police jur(y|ies)/i,
    null,
  ],
  [
    'open_meetings',
    /public comment|open meetings?|\bspeak\b|\bmeetings?\b|\bagendas?\b|\btestify\b|have a say|get involved|public hearing/i,
    null,
  ],
]

// The notes that fit an Ask question, best first. Words in the question
// count most. Words in the receipt or tracker being asked about, and its
// category, count less, so a record about a rate case still brings the
// LPSC note to "How does this work?".
export function civicNotesFor(
  question: string,
  about: { text?: string; categories?: ReadonlyArray<ReceiptCategory> } = {},
): Array<ContextNote> {
  const scored = NOTE_CUES.map(([key, cue, category], order) => {
    let score = 0
    if (cue.test(question)) score += 3
    if (about.text !== undefined && cue.test(about.text)) score += 1
    if (category !== null && about.categories?.includes(category)) score += 1
    return { key, score, order }
  })
  return scored
    .filter((note) => note.score > 0)
    .sort((left, right) => right.score - left.score || left.order - right.order)
    .slice(0, MAX_CIVIC_NOTES)
    .map((note) => CONTEXT_NOTES[note.key])
}

// The notes as plain text for the model.
export function civicContextText(notes: ReadonlyArray<ContextNote>): string {
  return notes
    .map((note) => [note.title, ...note.paragraphs].join('\n'))
    .join('\n\n')
}
