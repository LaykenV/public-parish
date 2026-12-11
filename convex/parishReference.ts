import type { JurisdictionSlug, ReceiptCategory } from './validators'

// Small curated reference notes (verified official meeting portals and agency
// links already tracked in sources/registry.ts). Injected into Ask ONLY when a
// resident asks a practical question (speaking, attending, finding agendas,
// contacting an agency, or checking who handles an issue) so normal prompts
// stay compact with zero context bloat.

export type ReferenceNote = {
  key: string
  title: string
  summary: string
  url: string
}

const ACTION_OR_PORTAL_CUE =
  /\b(speak|comment|attend|meeting|meetings|agenda|agendas|where|when|contact|portal|link|watch|livestream|submit|complain|complaint|hearing|show up|get involved|have a say|who regulates|who handles|who runs|council|police jury|commission)\b/i

const JURISDICTION_NOTES: Partial<Record<JurisdictionSlug, ReferenceNote>> = {
  'lafayette-parish': {
    key: 'ref-lafayette',
    title: 'Lafayette City-Parish Council meetings & agendas',
    summary:
      'Lafayette City and Parish Councils meet at the Ted A. Ardoin City-Parish Council Auditorium, 705 W. University Ave., Lafayette. Agendas and ordinances are posted on the official council portal.',
    url: 'https://apps.lafayettela.gov/obcouncil',
  },
  'east-baton-rouge-parish': {
    key: 'ref-ebr',
    title: 'East Baton Rouge Metro Council & Planning agendas',
    summary:
      'East Baton Rouge Metro Council and Planning Commission agendas, schedules, and public-comment instructions are posted on the City-Parish Agenda Center.',
    url: 'https://www.brla.gov/AgendaCenter/Metropolitan-Council-3',
  },
  'rapides-parish': {
    key: 'ref-rapides',
    title: 'Rapides Parish Police Jury & Alexandria City Council',
    summary:
      'Rapides Parish Police Jury agendas and minutes are posted at rppj.com, and Alexandria City Council agendas are posted at cityofalexandriala.com.',
    url: 'https://rppj.com',
  },
}

const AGENCY_NOTES: Array<{
  key: string
  cue: RegExp
  categories?: ReadonlyArray<ReceiptCategory>
  note: ReferenceNote
}> = [
  {
    key: 'ref-lpsc',
    cue: /\bLPSC\b|Public Service Commission|Entergy|Cleco|SWEPCO|utility|electric|rate case/i,
    categories: ['utilities'],
    note: {
      key: 'ref-lpsc',
      title: 'Louisiana Public Service Commission (LPSC)',
      summary:
        'LPSC open-session agendas, minutes, and commissioner district contacts are posted on lpsc.louisiana.gov. (Entergy New Orleans is regulated separately by the New Orleans City Council.)',
      url: 'https://lpsc.louisiana.gov/Agenda',
    },
  },
  {
    key: 'ref-led',
    cue: /\bITEP\b|Industrial Tax Exemption|Board of Commerce|tax break|exemption/i,
    categories: ['tax_breaks'],
    note: {
      key: 'ref-led',
      title: 'Louisiana Board of Commerce and Industry (ITEP)',
      summary:
        'Board of Commerce and Industry agendas, minutes, and ITEP rules are published by Louisiana Economic Development at opportunitylouisiana.gov.',
      url: 'https://www.opportunitylouisiana.gov/about-led/advisory-boards/louisiana-board-of-commerce-and-industry',
    },
  },
  {
    key: 'ref-lla',
    cue: /\bLLA\b|Legislative Auditor|\baudit\b/i,
    categories: ['audit_waste'],
    note: {
      key: 'ref-lla',
      title: 'Louisiana Legislative Auditor (LLA)',
      summary:
        'Full state and local audit reports and the fraud/waste hotline are published at lla.la.gov.',
      url: 'https://www.lla.la.gov',
    },
  },
  {
    key: 'ref-cpra',
    cue: /\bCPRA\b|Coastal Protection|levee|drainage|coastal/i,
    note: {
      key: 'ref-cpra',
      title: 'Coastal Protection and Restoration Authority (CPRA)',
      summary:
        'CPRA board meeting calendars, agendas, and project implementation updates are posted at coastal.la.gov/calendar/.',
      url: 'https://coastal.la.gov/calendar/',
    },
  },
  {
    key: 'ref-jlcb',
    cue: /\bJLCB\b|Joint Legislative Committee on the Budget/i,
    note: {
      key: 'ref-jlcb',
      title: 'Joint Legislative Committee on the Budget (JLCB)',
      summary:
        'JLCB meeting files and archived budget-change packets are posted at jlcb.legis.la.gov.',
      url: 'https://jlcb.legis.la.gov',
    },
  },
]

// Returns at most 2 compact verified reference notes, ONLY when the question
// asks for practical participation, agency contacts, or official portals.
export function referenceNotesFor(
  question: string,
  about: {
    jurisdictionSlug?: JurisdictionSlug
    text?: string
    categories?: ReadonlyArray<ReceiptCategory>
  } = {},
): Array<ReferenceNote> {
  if (!ACTION_OR_PORTAL_CUE.test(question)) return []
  const notes: Array<ReferenceNote> = []
  const seen = new Set<string>()
  const add = (note: ReferenceNote | undefined) => {
    if (!note || seen.has(note.key) || notes.length >= 2) return
    seen.add(note.key)
    notes.push(note)
  }

  if (about.jurisdictionSlug) {
    add(JURISDICTION_NOTES[about.jurisdictionSlug])
  }
  const combined = `${question}\n${about.text ?? ''}`
  for (const entry of AGENCY_NOTES) {
    const textHit = entry.cue.test(combined)
    const catHit =
      entry.categories?.some((c) => about.categories?.includes(c)) ?? false
    if (textHit || catHit) {
      add(entry.note)
    }
  }
  return notes
}

export function referenceContextText(
  notes: ReadonlyArray<ReferenceNote>,
): string {
  return notes
    .map((note) => `${note.title}: ${note.summary} (${note.url})`)
    .join('\n')
}
