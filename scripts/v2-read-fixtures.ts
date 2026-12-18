// Frozen government records for the reader and private replay checks.
export type Fixture = {
  sourceSlug: string
  name: string
  url: string
  digest: string
  count: number
  scans?: number
  held?: boolean
  archivedTemplates?: number
  blocked?: number[]
}

export const fixtures = {
  council: {
    sourceSlug: 'orleans-parish',
    name: '1051_M_City_Council_26-12-01_MINUTES.pdf',
    url: 'https://cityofno.legistar1.com/cityofno/meetings/2026/12/1051_M_City_Council_26-12-01_MINUTES.pdf',
    digest: '0fb703000d23089076cd55c31923f283873f8e9d4d512981dddb7ddc61ccb4e5',
    count: 43,
  },
  august: {
    sourceSlug: 'lpsc',
    name: 'August_12_2026_Minutes.pdf',
    url: 'https://lpsc.louisiana.gov/docs/minutes/August_12_2026_Minutes.pdf',
    digest: '88d2782697862022b5aff15d3cafac4c67c70e663c606ac0007cb0796186eb4c',
    count: 9,
  },
  december: {
    sourceSlug: 'lpsc',
    name: 'Dec_16_2026_Agenda.pdf',
    url: 'https://lpsc.louisiana.gov/docs/agenda/Dec_16_2026_Agenda.pdf',
    digest: 'd1465fa04b0ef5d9558c6c6700921a7e46e38c9d3c49aa877ac7d7d9a683f35e',
    count: 3,
  },
  minutes: {
    sourceSlug: 'plaquemines-parish',
    name: 'plaq702minutes.pdf',
    url: 'https://www.plaqueminesparish.gov/AgendaCenter/ViewFile/Minutes/_12102026-702',
    digest: 'ac7927b1a87c242dcc1009892c99060ce72d6c959ea4ec73c1e9a507828d1ae2',
    count: 30,
  },
  agenda: {
    sourceSlug: 'plaquemines-parish',
    name: 'plaq702agenda.pdf',
    url: 'https://www.plaqueminesparish.gov/AgendaCenter/ViewFile/Agenda/_12102026-702',
    digest: 'b066676a7e99c1f2c3730920ee8f048dd4aeb4f0d18273cb0e18819810bf63c4',
    count: 8,
  },
  port: {
    sourceSlug: 'plaquemines-parish',
    name: 'plaq703minutes.pdf',
    url: 'https://www.plaqueminesparish.gov/AgendaCenter/ViewFile/Minutes/_12102026-703',
    digest: 'eafaecff5c4563083c9313e86ad0cdac7895ab1b921ea7504e85390c349447cd',
    count: 14,
  },
  bossier: {
    sourceSlug: 'bossier-city',
    name: 'bossier825minutes.pdf',
    url: 'https://www.bossiercity.org/AgendaCenter/ViewFile/Minutes/_12012026-825',
    digest: '99893861be80d67ebd175a361f914be282c32d4bf1b4cab288100ada1eb8a483',
    count: 5,
  },
  gonzales: {
    sourceSlug: 'ascension-gonzales',
    name: 'ascension-gonzales-0.pdf',
    url: 'https://gonzalesla.com/wp-content/uploads/2026/12/2026-12-14-Public-Hearing-Regular-City-Council-Meeting-1.pdf',
    digest: 'bc5a1671c505462c7a70f95f864965e33d0b52fa61187ca35aa6058ce1b7b892',
    count: 2,
    scans: 2,
  },
  budget: {
    sourceSlug: 'lafayette-parish',
    name: 'lafayette-parish-1.pdf',
    url: 'https://www.lafayettela.gov/media/kqndor2e/adopted-operating-five-year-capital-improvement-budget-by-department-web12-7.pdf',
    digest: '30b1626e643564771451ae1e16a8118b7f1573d0872e9a18fb773b093f64fa0d',
    count: 498,
    scans: 91,
  },
  stBernard: {
    sourceSlug: 'st-bernard-parish',
    name: 'st-bernard-parish-0.pdf',
    url: 'https://www.sbpg.net/AgendaCenter/ViewFile/Agenda/_12152026-548',
    digest: 'f3deaa956058940367f97eeb4955aa237926a756a48913d5e34337ef8c20dd5b',
    count: 75,
    scans: 1,
    archivedTemplates: 13,
  },
  school: {
    sourceSlug: 'tangipahoa-school-board',
    name: 'tangipahoa-school-board-0.pdf',
    url: 'https://tangischools.community.diligentoneplatform.com/document/30361',
    digest: '22536e8ac3b312f8e9e4cff589df1ed8b8503dc6f590397ff27b125bb979525e',
    count: 59,
    scans: 6,
  },
} satisfies Record<string, Fixture>

// The earlier Laidley order is separate from the Evest filings.
export const docketFixtures = {
  report: {
    sourceSlug: 'lpsc-u-37882',
    name: 'doc-182562-1.pdf',
    url: 'https://lpscpubvalence.lpsc.louisiana.gov/portal/PSC/ViewFile?fileId=j0BgSEfQQco%3D',
    digest: '8b7f7c556dc7511affa7bed136eff292365798a266b48826172fba05d1229710',
    count: 47,
    scans: 47,
  },
  motion: {
    sourceSlug: 'lpsc-u-37882',
    name: 'doc-182966-1.pdf',
    url: 'https://lpscpubvalence.lpsc.louisiana.gov/portal/PSC/ViewFile?fileId=GBuBtlijzCw%3D',
    digest: '13527b7e46ef8c415ed07d1ca0433029aba413fb34e23750bb99b3feb6d09cb6',
    count: 44,
    scans: 44,
    held: true,
  },
  notice: {
    sourceSlug: 'lpsc-u-37882',
    name: 'doc-183021-1.pdf',
    url: 'https://lpscpubvalence.lpsc.louisiana.gov/portal/PSC/ViewFile?fileId=23OR5qvGieA%3D',
    digest: '9b93450b7fa2047cddf5d686f7de54cf13a825950238de607896d05397218464',
    count: 5,
    scans: 5,
  },
  petition: {
    sourceSlug: 'lpsc-u-37882',
    name: 'doc-182859-1.pdf',
    url: 'https://lpscpubvalence.lpsc.louisiana.gov/portal/PSC/ViewFile?fileId=j8vUvHvSH4k%3D',
    digest: '1bce0536d462db1160741692698f116d74122657fb58ad167dc5a6c355b6af23',
    count: 51,
    scans: 51,
  },
  laidley: {
    sourceSlug: 'lpsc-u-37425',
    name: 'doc-176967-1.pdf',
    url: 'https://lpscpubvalence.lpsc.louisiana.gov/portal/PSC/ViewFile?fileId=nDWn%2Fjuc2%2BA%3D',
    digest: '9185ef7e4130785574b53f0a0cff7216390428399d2aaac0265eebb7da838aaf',
    count: 44,
    scans: 6,
    held: true,
    blocked: [28],
  },
} satisfies Record<string, Fixture>
