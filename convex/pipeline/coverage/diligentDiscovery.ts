import {
  extractPublishedDate,
  parseDiligentMeetingDocuments,
} from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import {
  BLOCKED_PAGE,
  fetchAllowed,
  readBoundedBytes,
  USER_AGENT,
} from '../../sources/http'
import { SOURCES } from '../../sources/registry'
import { daysFrom, validDay } from '../policy'
import { sources as capital } from './capital'
import { isId, meetingOutput } from './diligentHtml'
import { sources as west } from './west'
import type { ExtraSource } from './types'

type Discover = NonNullable<ExtraSource['discover']>
type Report = Parameters<Discover>[2]
type Meeting = { id: number; day: string; label: string }
type RecordKind = 'agenda' | 'minutes'
type PortalFile = {
  id: number
  meeting: Meeting
  kind: RecordKind
  name: string
  pdf: boolean
}

const MAX_MEETINGS = 20
const MAX_FILES = 20
const MAX_HTML = 36
const MAX_ATTACHMENTS = 160

function row(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function list(body: string): unknown[] {
  const data: unknown = JSON.parse(body)
  if (!Array.isArray(data)) throw new Error('Expected a Diligent list.')
  return data
}

function calendar(rows: unknown[], from: string, to: string, report: Report) {
  const meetings = new Map<number, Meeting>()
  const conflicts = new Set<number>()
  for (const value of rows) {
    if (row(value) && value.Published === false) continue
    if (
      !row(value) ||
      value.Published !== true ||
      !isId(value.Id) ||
      typeof value.MeetingDate !== 'string' ||
      !validDay(value.MeetingDate)
    ) {
      report('Invalid public Diligent meeting.')
      continue
    }
    const day = value.MeetingDate
    if (day < from || day > to) continue
    if (conflicts.has(value.Id)) continue
    const old = meetings.get(value.Id)
    if (old && old.day !== day) {
      meetings.delete(value.Id)
      conflicts.add(value.Id)
      report('Conflicting Diligent meeting dates.')
      continue
    }
    const name = value.Name ?? value.CleanName
    const label =
      (typeof value.MeetingTypeName === 'string' ? value.MeetingTypeName : '') +
      ' ' +
      (typeof name === 'string' ? name : '')
    meetings.set(value.Id, { id: value.Id, day, label })
  }
  if (meetings.size > MAX_MEETINGS) report('Diligent meeting limit reached.')
  return [...meetings.values()]
    .sort((a, b) => b.day.localeCompare(a.day) || b.id - a.id)
    .slice(0, MAX_MEETINGS)
}

function meetingFiles(rows: unknown[], meeting: Meeting, report: Report) {
  const files = new Map<number, PortalFile>()
  if (rows.length > MAX_FILES) report('Diligent meeting file limit reached.')
  for (const value of rows.slice(0, MAX_FILES)) {
    if (
      !row(value) ||
      !isId(value.Id) ||
      value.MeetingId !== meeting.id ||
      typeof value.Name !== 'string'
    ) {
      report('Incorrect Diligent document for meeting ' + meeting.id)
      continue
    }
    const name = value.Name.trim()
    const match = /\b(agenda|minutes)\s*-\s*(html|pdf)$/i.exec(name)
    if (!match) {
      report('Unknown Diligent document type for meeting ' + meeting.id)
      continue
    }
    const kind = match[1].toLowerCase() === 'agenda' ? 'agenda' : 'minutes'
    if (files.has(value.Id)) {
      if (files.get(value.Id)?.name !== name)
        report('Conflicting Diligent file labels.')
      continue
    }
    files.set(value.Id, {
      id: value.Id,
      name,
      meeting,
      kind,
      pdf: match[2].toLowerCase() === 'pdf',
    })
  }
  if (!files.size)
    report('No public Diligent documents for meeting ' + meeting.id)
  return [...files.values()]
}

// Reuse the PDF adapter's choice for this meeting, including its name
// filters. A committee can be missing from the existing board listings.
// The same list response tells us which files remain, without another GET.
const packetListings = [...SOURCES, ...capital, ...west]
  .flatMap((source) => source.listings)
  .filter((listing) => listing.kind === 'diligent_json')

function packetUrls(meeting: Meeting, files: PortalFile[], hosts: string[]) {
  const selected = new Set<string>()
  const rows = files.map((file) => ({ Id: file.id, Name: file.name }))
  for (const listing of packetListings) {
    if (
      !hosts.includes(listing.tenant + '.community.diligentoneplatform.com') ||
      (listing.meetingFilter && !listing.meetingFilter.test(meeting.label))
    )
      continue
    for (const doc of parseDiligentMeetingDocuments(
      { Id: meeting.id },
      rows,
      listing.tenant,
      hosts,
      { documentFilter: listing.documentFilter },
    ))
      selected.add(doc.url)
  }
  return selected
}

function record(file: PortalFile, url: string): FoundDocument {
  return {
    url,
    title: file.name,
    recordKind: file.kind,
    meetingDay: file.meeting.day,
    publishedDate: file.meeting.day,
    officialId: 'diligent:' + file.meeting.id + ':' + file.id,
  }
}

export const discoverDiligent: Discover = async (source, now, report) => {
  const day = now.toISOString().slice(0, 10)
  const from = daysFrom(day, -66)
  const to = daysFrom(day, 60)
  const origin = new URL(source.rootUrl).origin
  const service = origin + '/Services/MeetingsService.svc/meetings'
  const document = (id: number) => origin + '/document/' + id
  const deadline = Date.now() + 90_000
  async function read(url: string) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('Diligent deadline reached.')
    const { response, finalUrl } = await fetchAllowed(
      url,
      { headers: { 'User-Agent': USER_AGENT } },
      source.allowedHosts,
      Math.min(remaining, 12_000),
    )
    if (
      !response.ok ||
      response.status === 206 ||
      new URL(finalUrl).origin !== origin
    ) {
      await response.body?.cancel().catch(() => {})
      throw new Error('Missing Diligent response.')
    }
    const bytes = await readBoundedBytes(response, finalUrl, 1024 * 1024)
    const body = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (BLOCKED_PAGE.test(body.slice(0, 5_000)))
      throw new Error('Diligent access check.')
    return body
  }

  const meetings = calendar(
    list(await read(service + '?from=' + from + '&to=' + to)),
    from,
    to,
    report,
  )
  const catalog = new Map<number, PortalFile>()
  const records = new Map<number, FoundDocument>()
  const pdfs: FoundDocument[] = []
  const attachments = new Map<string, FoundDocument>()
  const minutes = new Map<string, string | undefined>()
  for (const meeting of meetings) {
    try {
      const rows = list(await read(service + '/' + meeting.id + '/documents'))
      const files = meetingFiles(rows, meeting, report)
      const covered = packetUrls(meeting, files, source.allowedHosts)
      for (const file of files) {
        if (catalog.has(file.id)) {
          report('Diligent document repeated across meetings.')
          continue
        }
        catalog.set(file.id, file)
        if (file.pdf && !covered.has(document(file.id))) {
          pdfs.push(record(file, document(file.id)))
        }
      }
    } catch {
      report('Could not list Diligent documents for meeting ' + meeting.id)
    }
  }

  let htmlReads = 0
  const limits = new Set<string>()
  function collectLinks(
    links: ReturnType<typeof meetingOutput>['links'],
    meeting: Meeting,
  ) {
    for (const link of links) {
      const id = link.url.split('/').pop()!
      if (
        catalog.has(Number(id)) ||
        attachments.has(link.url) ||
        minutes.has(link.url)
      )
        continue
      const title = link.title || 'Meeting attachment'
      if (/\s-\s*minutes(?:\s*-\s*html)?$/i.test(title)) {
        const date = extractPublishedDate('', title)
        if (date && (date < from || date > to)) continue
        if (minutes.size >= MAX_HTML) limits.add('linked minutes')
        else minutes.set(link.url, date)
        continue
      }
      if (attachments.size >= MAX_ATTACHMENTS) {
        limits.add('attachment')
        continue
      }
      // Policy titles such as "Minutes of Board Meetings.pdf" are exhibits.
      const prior = /\bminutes(?:[_ -]revised)?\.pdf$/i.test(title)
      const date = prior ? extractPublishedDate('', title) : meeting.day
      attachments.set(link.url, {
        url: link.url,
        title,
        recordKind: prior ? 'minutes' : 'other',
        ...(date && { meetingDay: date, publishedDate: date }),
        // The same upload can be linked again at the next meeting.
        officialId: 'diligent:attachment:' + id,
      })
    }
  }

  async function scan(url: string, expected?: PortalFile, linkedDay?: string) {
    if (htmlReads >= MAX_HTML || Date.now() >= deadline) {
      limits.add('HTML or time')
      return
    }
    htmlReads++
    try {
      const page = meetingOutput(await read(url), origin)
      const meeting = meetings.find((m) => m.id === page.meetingId)
      const file = catalog.get(page.documentId)
      const kind = expected?.kind ?? 'minutes'
      const titleDay = extractPublishedDate('', page.title)
      if (
        !meeting ||
        (linkedDay && linkedDay !== meeting.day) ||
        (titleDay && titleDay !== meeting.day) ||
        (expected && expected.id !== page.documentId) ||
        (file &&
          (file.pdf || file.meeting.id !== meeting.id || file.kind !== kind)) ||
        !new RegExp('\\b' + kind + '\\s*-\\s*html$', 'i').test(page.title)
      ) {
        report('Mismatched Diligent meeting output.')
        return
      }
      // The later agenda can be the only index for a prior meeting's minutes.
      // The ID inside the linked page identifies which copy it points to.
      records.set(
        page.documentId,
        record(
          file ?? {
            id: page.documentId,
            name: page.title,
            kind,
            meeting,
            pdf: false,
          },
          url,
        ),
      )
      collectLinks(page.links, meeting)
    } catch {
      report(
        'Could not read Diligent ' +
          (expected?.kind ?? 'linked minutes') +
          ' HTML.',
      )
    }
  }

  // Follow only same-tenant document links. Resolve prior minutes before
  // reading numeric minutes so a GUID and its numeric alias cost one lookup.
  for (const file of catalog.values()) {
    if (!file.pdf && file.kind === 'agenda') await scan(document(file.id), file)
  }
  const checked = new Set<string>()
  async function resolveMinutes() {
    for (const [url, date] of minutes) {
      if (checked.has(url)) continue
      checked.add(url)
      await scan(url, undefined, date)
    }
  }
  await resolveMinutes()
  for (const file of catalog.values()) {
    if (!file.pdf && file.kind === 'minutes' && !records.has(file.id)) {
      await scan(document(file.id), file)
    }
  }
  await resolveMinutes()
  for (const limit of limits) report('Diligent ' + limit + ' limit reached.')
  return [...records.values(), ...pdfs, ...attachments.values()]
}
