import {
  documentLinks,
  extractPublishedDate,
  listDocuments,
} from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import { daysFrom } from '../policy'
import { getJson, object, readListing } from './riverFetch'
import type { Discover, Report } from './riverFetch'
import { missingCouncilFiles } from './riverGranicus'

type Client = 'cityofno' | 'norta'

// Legistar's event PDF has attachment captions. The public event items
// supply the actual files, including utility filings and draft minutes.
// Never infer the outcome of a matter from its inclusion in this list.
export function packetFiles(
  client: Client,
  meeting: FoundDocument,
  items: unknown,
  report: Report,
): FoundDocument[] {
  if (!Array.isArray(items)) throw new Error('Missing Legistar items.')
  if (items.length > 600) report('Event item limit reached.')
  const files: FoundDocument[] = []
  const prefix =
    'https://' + client + '.legistar1.com/' + client + '/attachments/'
  for (const item of items.slice(0, 600)) {
    if (
      !object(item) ||
      typeof item.EventItemEventId !== 'number' ||
      'legistar:' + item.EventItemEventId !== meeting.officialId ||
      !Array.isArray(item.EventItemMatterAttachments)
    ) {
      report('Unmatched or incomplete event item.')
      continue
    }
    for (const file of item.EventItemMatterAttachments) {
      if (!object(file) || file.MatterAttachmentShowOnInternetPage !== true)
        continue
      const url = file.MatterAttachmentHyperlink
      if (
        file.MatterAttachmentIsHyperlink !== false ||
        typeof url !== 'string' ||
        !url.startsWith(prefix) ||
        !/^[\da-f-]{36}\.pdf$/i.test(url.slice(prefix.length))
      ) {
        report('Public attachment outside the supported PDF archive.')
        continue
      }
      if (files.length === 600) {
        report('Meeting attachment limit reached.')
        return files
      }
      const matter =
        typeof item.EventItemMatterFile === 'string'
          ? item.EventItemMatterFile
          : ''
      const caption =
        typeof file.MatterAttachmentName === 'string'
          ? file.MatterAttachmentName.trim()
          : ''
      const minutes = /\bminutes\b/i.test(caption)
      // A draft for a previous meeting can be attached to today's agenda.
      // Preserve its caption and do not date those minutes to today's vote.
      const minutesCaption = caption.replace(
        /\b(\d{1,2})[./](\d{1,2})[./](\d\d)\b/g,
        '$1-$2-20$3',
      )
      const day = minutes
        ? extractPublishedDate('', minutesCaption)
        : meeting.meetingDay
      files.push({
        url,
        title: [matter, caption || 'Attachment', meeting.title]
          .filter(Boolean)
          .join(' · '),
        recordKind: minutes ? 'minutes' : 'other',
        ...(day && { meetingDay: day }),
        ...(minutes && (day ? { publishedDate: day } : { dateConflict: true })),
      })
    }
  }
  return files
}

export function legistarPackets(client: Client): Discover {
  return async (source, now, report) => {
    const meetings = await listDocuments(
      source,
      {
        kind: 'legistar_json',
        client,
        label: source.name,
        bodyFilter:
          client === 'cityofno'
            ? /^City Council$/i
            : /^Board of Commissioners$/i,
      },
      now,
      report,
      true,
    )
    const files = new Map<string, FoundDocument>()
    if (client === 'cityofno') {
      try {
        for (const file of await missingCouncilFiles(
          source,
          meetings,
          now,
          report,
        )) {
          files.set(file.url, file)
          if (file.recordKind === 'agenda') meetings.push(file)
        }
      } catch {
        report('Could not reconcile the council recording index.')
      }
    }
    if (meetings.length > 10)
      report('Only the ten most recent meeting packets were checked.')
    for (const meeting of meetings.slice(0, 10)) {
      const id = /^legistar:(\d+)$/.exec(meeting.officialId ?? '')?.[1]
      if (!id) {
        report('Missing Legistar event number.')
        continue
      }
      try {
        const url =
          'https://webapi.legistar.com/v1/' +
          client +
          '/events/' +
          id +
          '/eventitems?Attachments=1'
        const items = await getJson(source, url)
        for (const file of packetFiles(client, meeting, items, report)) {
          if (!files.has(file.url)) files.set(file.url, file)
        }
      } catch {
        report('Could not read a Legistar event packet.')
      }
    }
    return [...files.values()]
  }
}

// The two grids behind the debt board's site use DateCreated for sorting.
// Minutes can arrive many months later. Read the meeting date from Title.
export const debtBoard: Discover = async (source, _now, report) => {
  const base = 'https://bolcd.com/BoardMeetings/'
  const files: FoundDocument[] = []
  for (const kind of ['agenda', 'minutes'] as const) {
    const grid = kind === 'agenda' ? 'MeetingNoticesRead' : 'BoardMeetingsRead'
    try {
      const data = await getJson(
        source,
        base + grid + '?page=1&pageSize=100&sort=DateCreated-desc',
      )
      if (!object(data) || !Array.isArray(data.Data) || !data.Data.length)
        throw new Error('Empty report grid.')
      if (
        typeof data.Total !== 'number' ||
        data.Total > data.Data.length ||
        data.Data.length > 100
      ) {
        report('Debt board grid truncated.')
      }
      for (const row of data.Data.slice(0, 100)) {
        if (
          !object(row) ||
          row.BusinessEntityId !== 1 ||
          typeof row.Title !== 'string' ||
          typeof row.Id !== 'number' ||
          !Number.isSafeInteger(row.Id) ||
          row.Id <= 0
        ) {
          report('Unrecognized debt board report.')
          continue
        }
        const title = row.Title.replace(
          /^(20\d\d) ([A-Za-z]+ \d{1,2}(?:st|nd|rd|th)?)\b/,
          '$2, $1',
        )
        const day = extractPublishedDate('', title)
        files.push({
          url: base + 'BoardMeetingPDF/?ReportId=' + row.Id,
          title: row.Title,
          recordKind: kind,
          ...(day && { meetingDay: day, publishedDate: day }),
        })
      }
    } catch {
      report('Could not read debt board ' + kind + ' grid.')
    }
  }
  return files
}

// The contracts viewer reuses some working IDs across unrelated suppliers.
// Match the viewer's file encoding, including literal '#' in amendments.
// No amount, award date, department or supplier is safe to copy from a row.
export function contractFiles(rows: unknown, report: Report) {
  if (!Array.isArray(rows)) throw new Error('Missing city contracts list.')
  const docs = new Map<string, FoundDocument>()
  if (rows.length > 600) report('Active contract limit reached.')
  for (const row of rows.slice(0, 600)) {
    const path =
      object(row) && typeof row.hyperlink === 'string' ? row.hyperlink : ''
    const name = /^pdfs\/([^/\\]+\.pdf)$/i.exec(path)?.[1]
    if (!name || name.length > 500) {
      report('Unsupported city contract file.')
      continue
    }
    const url = 'https://contracts.nola.gov/pdfs/' + encodeURIComponent(name)
    docs.set(url, {
      url,
      title: 'City contract file · ' + name,
      recordKind: 'other',
    })
  }
  return [...docs.values()]
}

export const contracts: Discover = async (source, _now, report) =>
  contractFiles(
    await getJson(source, 'https://contracts.nola.gov/data/active_list.json'),
    report,
  )

export const millages: Discover = async (source, now, report) => {
  const html = await readListing(source, source.rootUrl)
  const year = /<th[^>]*>\s*(20\d\d) Levy\s*<\/th>/i.exec(html)?.[1]
  if (
    !year ||
    !/Orleans Levee District/i.test(html) ||
    !/Algiers Levee District/i.test(html)
  ) {
    throw new Error('No current city levy table.')
  }
  if (Number(year) < now.getUTCFullYear()) report('Prior year levy table.')
  return [
    {
      url: source.rootUrl,
      title: year + ' New Orleans millages and district fees',
      recordKind: 'other',
    },
  ]
}

// The portal groups multiple years newest first, but the rows inside
// each year run January to December. A reversal would select old years.
export const introductions: Discover = async (source, now, report) => {
  const html = await readListing(source, source.rootUrl)
  const start = daysFrom(now.toISOString().slice(0, 10), -100)
  const links = documentLinks(
    html,
    source.rootUrl,
    /\/DocumentCenter\/View\/\d+\/[^ ]*Introduct/i,
    source.allowedHosts,
  )
  const rows: FoundDocument[] = []
  for (const doc of links) {
    const date = /^(\d{1,2})-(\d{1,2})-(\d\d)\b/.exec(doc.title)
    if (!date) continue
    const day = extractPublishedDate(
      '',
      date[1] + '-' + date[2] + '-20' + date[3],
    )
    if (!day || day < start) continue
    // One bundle can contain proposals before two different authorities.
    // Avoid routing the entire bundle to the port based on a shared caption.
    rows.push({
      url: doc.url,
      title:
        'Introductions · ' +
        day +
        ' · ' +
        (/\bport\b/i.test(doc.title) ? 'Council and Port' : 'Council'),
      recordKind: 'other',
      meetingDay: day,
      publishedDate: day,
    })
  }
  if (!rows.length) report('No recent introductions.')
  return rows.sort((a, b) =>
    (b.meetingDay ?? '').localeCompare(a.meetingDay ?? ''),
  )
}
