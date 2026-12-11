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
    title: 'Lafayette City-Parish Council & School Board',
    summary:
      'Lafayette City and Parish Councils meet at 705 W. University Ave., Lafayette (official council hub at lafayettela.gov/your-government/city-and-parish-councils/ and document archive at apps.lafayettela.gov/obcouncil). Lafayette Parish School Board agendas and minutes are posted at lpss-online.community.diligentoneplatform.com.',
    url: 'https://www.lafayettela.gov/your-government/city-and-parish-councils/',
  },
  'east-baton-rouge-parish': {
    key: 'ref-ebr',
    title: 'East Baton Rouge Metro Council, Planning & School Board',
    summary:
      'East Baton Rouge Metro Council and Planning Commission agendas are posted at brla.gov/AgendaCenter. East Baton Rouge Parish School Board minutes and agendas are posted at ebr-schools.community.diligentoneplatform.com.',
    url: 'https://www.brla.gov/AgendaCenter/Metropolitan-Council-3',
  },
  'rapides-parish': {
    key: 'ref-rapides',
    title: 'Rapides Parish Police Jury & Alexandria City Council',
    summary:
      'Rapides Parish Police Jury agendas and minutes are posted at rppj.com, and Alexandria City Council agendas are posted at cityofalexandriala.com.',
    url: 'https://rppj.com',
  },
  'orleans-parish': {
    key: 'ref-orleans',
    title: 'New Orleans City Council, Utility Committee & SWBNO',
    summary:
      'New Orleans City Council agendas, minutes, and Utility Committee dockets (including Entergy New Orleans rates) are posted at council.nola.gov. Sewerage & Water Board of New Orleans (SWBNO) agendas are posted at swbno.org/BoardMeetings.',
    url: 'https://council.nola.gov/meetings/',
  },
  'ascension-parish': {
    key: 'ref-ascension',
    title: 'Ascension Parish Council & City of Gonzales agendas',
    summary:
      'Ascension Parish Council, Finance, and Planning agendas are posted on the parish CivicClerk portal (ascensionparishla.portal.civicclerk.com), and City of Gonzales Council agendas are posted at gonzalesla.com/about/city-council/.',
    url: 'https://ascensionparishla.portal.civicclerk.com',
  },
  'livingston-parish': {
    key: 'ref-livingston',
    title: 'Livingston Parish Council agendas & minutes',
    summary:
      'Livingston Parish Council agendas, minutes, and meeting schedules are posted on the official Parish Council Agenda Center.',
    url: 'https://www.livingstonparishcouncil.com/AgendaCenter',
  },
  'vermilion-parish': {
    key: 'ref-vermilion',
    title: 'Vermilion Parish Police Jury agendas & notices',
    summary:
      'Vermilion Parish Police Jury meeting agendas, committee notices, and public hearings are posted at vppj.org.',
    url: 'https://www.vppj.org',
  },
  'calcasieu-parish': {
    key: 'ref-calcasieu',
    title: 'Calcasieu Parish Police Jury, Lake Charles & Sulphur',
    summary:
      'Calcasieu Parish Police Jury agendas are posted at calcasieu.gov/government/pj-minutes-and-agendas, Lake Charles City Council at lakecharlesla.portal.civicclerk.com, and Sulphur City Council at sulphurla.gov/agendacenter.',
    url: 'https://www.calcasieu.gov/government/pj-minutes-and-agendas',
  },
  'tangipahoa-parish': {
    key: 'ref-tangipahoa',
    title: 'Tangipahoa Parish Council & School Board agendas',
    summary:
      'Tangipahoa Parish Council agendas are posted on tangipahoaparishla.portal.civicclerk.com, and Tangipahoa Parish School Board agendas and minutes are posted on tangischools.community.diligentoneplatform.com.',
    url: 'https://tangipahoaparishla.portal.civicclerk.com',
  },
  'bossier-parish': {
    key: 'ref-bossier',
    title: 'Bossier Parish Police Jury, Bossier City & School Board',
    summary:
      'Bossier Parish Police Jury agendas and minutes are posted at bossierparishla.gov, Bossier City Council minutes at bossiercity.org/AgendaCenter/City-Council-7, and Bossier Parish School Board packets at bossierschools.community.diligentoneplatform.com.',
    url: 'https://www.bossierparishla.gov/police-jury/meetings-and-agendas',
  },
  'st-bernard-parish': {
    key: 'ref-st-bernard',
    title: 'St. Bernard Parish Council agendas & minutes',
    summary:
      'St. Bernard Parish Council agendas, public notices, and minutes are posted on the parish Agenda Center.',
    url: 'https://www.sbpg.net/AgendaCenter',
  },
  'plaquemines-parish': {
    key: 'ref-plaquemines',
    title: 'Plaquemines Parish Council agendas & minutes',
    summary:
      'Plaquemines Parish Council agendas and public meeting notices are posted on the parish Agenda Center.',
    url: 'https://www.plaqueminesparish.gov/AgendaCenter',
  },
  'ouachita-parish': {
    key: 'ref-ouachita',
    title: 'Ouachita Parish Police Jury & West Monroe agendas',
    summary:
      'Ouachita Parish Police Jury agendas, budget packets, and minutes are posted at oppj.org, and City of West Monroe Board of Aldermen agendas are posted at cityofwestmonroe.com/AgendaCenter.',
    url: 'https://www.oppj.org/departments/administration/documents/meetingsagendaandminutes.php',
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
  {
    key: 'ref-sbc',
    cue: /State Bond Commission|\bbond commission\b|\bbond election\b|\bmillage\b|\bbond issue\b/i,
    categories: ['taxes_fees'],
    note: {
      key: 'ref-sbc',
      title: 'Louisiana State Bond Commission',
      summary:
        'The State Bond Commission reviews parish, city, school-board, and state bond issues and local tax elections. Agendas and packets are posted at treasury.la.gov/download-agenda.',
      url: 'https://www.treasury.la.gov/download-agenda',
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
