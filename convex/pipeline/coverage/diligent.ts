import { discoverDiligent } from './diligentDiscovery'
import type { BodyCheck, ExtraSource } from './types'

const districts = [
  {
    key: 'bossier',
    parish: 'bossier-parish',
    name: 'Bossier',
    tenant: 'bossierschools',
    gap: 'Regular and special sessions can share a date. A bid recommendation does not establish an award.',
  },
  {
    key: 'ebr',
    parish: 'east-baton-rouge-parish',
    name: 'East Baton Rouge',
    tenant: 'ebr-schools',
    gap: 'November packets exceeded 25 MiB. The web agendas list supporting files separately, some without file extensions.',
  },
  {
    key: 'lafayette',
    parish: 'lafayette-parish',
    name: 'Lafayette',
    tenant: 'lpss-online',
    gap: 'A revised agenda can list removals above item 1. Check the minutes for any later vote.',
  },
  {
    key: 'tangipahoa',
    parish: 'tangipahoa-parish',
    name: 'Tangipahoa',
    tenant: 'tangischools',
    gap: 'The board and committees meet on the same day. Some exhibits have Word filenames and need a separate format check.',
  },
  {
    key: 'vermilion',
    parish: 'vermilion-parish',
    name: 'Vermilion',
    tenant: 'vpsb-net',
    gap: 'The October regular minutes have two versions with different meeting numbers in the adjournment line.',
  },
] as const

export const sources: ExtraSource[] = districts.map((district) => {
  const host = district.tenant + '.community.diligentoneplatform.com'
  return {
    slug: district.key + '-school-documents',
    name:
      district.name +
      ' Parish School Board web agendas, minutes and attachments',
    jurisdictionSlug: district.parish,
    category: 'school_board',
    rootUrl: 'https://' + host + '/Portal/',
    allowedHosts: [host],
    cadenceHours: 6,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings: [],
    discover: discoverDiligent,
  }
})

export const bodies: BodyCheck[] = districts.map((district, i) => ({
  parish: district.parish,
  body: district.name + ' Parish School Board',
  kind: 'school',
  officialUrl: sources[i].rootUrl,
  sourceSlugs: [sources[i].slug],
  channels: ['agenda', 'minutes', 'attachment'],
  checkedOn: '2026-12-17',
  gaps: [
    district.gap,
    'The public list gives no reliable posting time or approval status for each version. Only attachments on the district portal are included.',
  ],
  fallback:
    'Open the meeting in the district portal. Compare the packet, web version and minutes linked by the next agenda.',
}))
