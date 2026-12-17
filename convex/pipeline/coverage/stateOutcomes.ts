import type { FoundDocument } from '../../sources/adapters'
import { hostAllowed } from '../../sources/http'
import { sourceConfig } from '../../sources/registry'
import type { Discover, Report } from './riverFetch'
import { discoverLettings } from './stateOutcomesDotd'
import {
  attr,
  elements,
  indexReader,
  IndexStop,
  label,
  usDay,
  windowDays,
} from './stateOutcomesHtml'
import type { Element, IndexReader } from './stateOutcomesHtml'
import type { BodyCheck, ExtraSource } from './types'

const packets = sourceConfig('state-bond-commission')!
const calendar = 'https://www.treasury.la.gov/state-bond-commission'
const archive = 'https://www.treasury.la.gov/bond-commission-meetings-archive'
const lettings = 'https://wwwapps.dotd.la.gov/engineering/lettings/'

function pdf(anchor: Element) {
  const href = attr(anchor, 'href')
  if (!href || !URL.canParse(href, calendar)) return
  const url = new URL(href, calendar)
  url.hash = ''
  if (url.protocol !== 'https:' || !hostAllowed(url.href, packets.allowedHosts))
    return
  if (!/^\/(?:_files\/)?ugd\/[\w-]+\.pdf$/i.test(url.pathname)) return
  return url.href
}

function documentLabel(text: string, column: number) {
  const key = text.toUpperCase().replace(/[\s()*]/g, '')
  if (column === 4 && key === 'PRELIMINARY') return 'Preliminary agenda'
  if (column === 5 && key === 'POSTED') return 'Posted agenda'
  if (column === 6) {
    if (key === 'SAP') return 'Agenda, same as posted (SAP)'
    if (key === 'FINAL') return 'Final agenda'
    if (key === 'MINUTES') return 'Minutes'
    if (key === 'CANCELLATIONNOTICE') return 'Cancellation notice'
  }
  if (column === 7) {
    if (/^LOC\d+$/.test(key)) return key + ' line of credit certificate'
    if (/^RES\d+$/.test(key)) return key + ' rescission certificate'
  }
}

type Meeting = { day: string; cells: Element[] }
type Page = Awaited<ReturnType<IndexReader>>

function meetingRows(page: Page, report: Report, from?: string) {
  const meetings: Meeting[] = []
  for (const table of elements(page, 'table')) {
    const rows = elements(table, 'tr').map((row) =>
      row.childNodes.filter(
        (node): node is Element =>
          'tagName' in node && ['th', 'td'].includes(node.tagName),
      ),
    )
    const headers = rows.at(0)?.map((cell) => label(cell).toLowerCase())
    if (headers?.[0] !== 'meeting date') continue
    // Older Wix archive tables have an extra sort column and short years.
    if (
      from &&
      !rows.some((row) => row.length && (usDay(label(row[0])) ?? '') >= from)
    )
      continue
    if (
      headers[6] !== 'post meeting' ||
      !headers[7]?.includes('certificates')
    ) {
      report('Unrecognized commission calendar columns.')
      continue
    }
    for (const cells of rows.slice(1)) {
      const day = cells.length === 8 && usDay(label(cells[0]))
      if (!day) {
        report('Invalid commission meeting date or row.')
        continue
      }
      if (!from || day >= from) meetings.push({ day, cells })
    }
  }
  return meetings
}

// One calendar can span multiple years. January also appears at the end
// of the preceding table. Never use the filing deadlines or election date.
const discoverCommission: Discover = async (source, now, report) => {
  const read = indexReader(source.rootUrl, 3 * 1024 * 1024)
  const { today, start } = windowDays(now)
  const meetings = meetingRows(await read(source.rootUrl), report)
  if (!meetings.length)
    throw new Error('Missing State Bond Commission calendar.')
  // The registry already owns the packet listing. Check its current links
  // even if a packet has been relabeled in the meeting table.
  const owned = new Set<string>()
  try {
    for (const link of elements(await read(packets.rootUrl), 'a')) {
      if (!/\b(?:packet|agenda)\b/i.test(label(link))) continue
      const url = pdf(link)
      if (url) owned.add(url)
    }
  } catch (error) {
    // Withhold potentially overlapping agendas until the next check.
    if (error instanceof IndexStop) report(error.message)
  }
  if (!owned.size) report('Could not check the commission packet URLs.')
  else if (!meetings.some(({ day }) => day.slice(0, 7) <= start.slice(0, 7))) {
    try {
      meetings.push(...meetingRows(await read(archive), report, start))
    } catch (error) {
      report(
        error instanceof IndexStop
          ? error.message
          : 'Could not read the previous commission calendar.',
      )
    }
    if (!meetings.some(({ day }) => day.startsWith(start.slice(0, 7))))
      report('Commission archive does not cover the requested months.')
  }

  const files = new Map<string, FoundDocument>()
  const canceled = new Set<string>()
  meetings.sort((a, b) => b.day.localeCompare(a.day))
  for (const { day, cells } of meetings) {
    for (let column = 4; column < cells.length; column++) {
      for (const link of elements(cells[column], 'a')) {
        const text = label(link)
        if (/^(?:➲|video|audio)$/i.test(text)) continue
        const url = pdf(link)
        if (url && owned.has(url)) continue
        const name = documentLabel(text, column)
        if (!name || !url) {
          report('Unsupported link in the commission meeting table.')
          continue
        }
        if (name === 'Cancellation notice') canceled.add(day)
        const recordKind =
          name === 'Minutes'
            ? 'minutes'
            : column === 7 || name === 'Cancellation notice'
              ? 'other'
              : 'agenda'
        if (!owned.size && recordKind === 'agenda') continue
        const old = files.get(url)
        if (old) {
          // Posted and SAP can link to exactly the same file.
          if (old.meetingDay !== day || old.recordKind !== recordKind) {
            report('Conflicting date or kind for one commission file.')
            files.set(url, {
              url,
              title: packets.name + ' document',
              recordKind: 'other',
              dateConflict: true,
            })
          }
          continue
        }
        files.set(url, {
          url,
          title: packets.name + ' · ' + name + ' · ' + day,
          meetingDay: day,
          recordKind,
        })
      }
    }
  }
  // A blank future row proves only a scheduled date. Keep the calendar
  // once, under its real URL, and advance to its next date on each check.
  const next = meetings
    .reverse()
    .find(({ day }) => day >= today && !canceled.has(day))
  if (next)
    files.set(calendar, {
      url: calendar,
      title: packets.name + ' meeting calendar',
      meetingDay: next.day,
      recordKind: 'other',
    })
  if (
    ![...files.values()].some(
      (f) =>
        f.recordKind === 'minutes' &&
        f.meetingDay &&
        f.meetingDay >= start &&
        f.meetingDay <= today,
    )
  )
    report('No recent State Bond Commission minutes.')
  if (files.size > 200) report('Commission document limit reached.')
  return [...files.values()].slice(0, 200)
}

export const sources: ExtraSource[] = [
  {
    ...packets,
    slug: 'state-bond-commission-outcomes',
    name: packets.name + ' meeting calendar, agendas, minutes and certificates',
    rootUrl: calendar,
    cadenceHours: 6,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings: [],
    discover: discoverCommission,
  },
  {
    slug: 'dotd-lettings',
    name: 'Louisiana DOTD construction notices, addenda and bid results',
    jurisdictionSlug: 'louisiana',
    category: 'budget',
    rootUrl: lettings,
    allowedHosts: [new URL(lettings).hostname],
    cadenceHours: 6,
    maxDocsPerRun: 8,
    firecrawl: 'never',
    listings: [],
    discover: discoverLettings,
  },
]

export const bodies: BodyCheck[] = [
  {
    parish: 'louisiana',
    body: packets.name,
    kind: 'other',
    officialUrl: calendar,
    sourceSlugs: [packets.slug, sources[0].slug],
    checkedOn: '2026-12-17',
    channels: ['notice', 'agenda', 'minutes', 'result', 'attachment'],
    gaps: [
      'The schedule can change. A calendar date or an agenda does not establish the vote or the first posting time.',
      'Some scanned certificates and agendas need OCR. Older archive tables can omit months.',
    ],
    fallback:
      'Match the numbered agenda to the minutes. Check the certificate and every exhibit for later credit changes.',
  },
  {
    parish: 'louisiana',
    body: 'Louisiana Department of Transportation and Development',
    kind: 'other',
    officialUrl: lettings,
    sourceSlugs: [sources[1].slug],
    checkedOn: '2026-12-17',
    channels: ['notice', 'result', 'attachment'],
    gaps: [
      'A bid result identifies a bid. It cannot establish a contract award, payment or completed work.',
      'The six-month planning app, restricted plans and bidder registration are outside this check.',
    ],
    fallback:
      'Check addenda for withdrawals or a new opening date. Verify any award separately against a dated agency record for the same proposal.',
  },
]
