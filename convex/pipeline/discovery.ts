import { listDocuments } from '../sources/adapters'
import {
  coastalCalendar,
  emptyFuturePage,
  unpublishedArchive,
} from './coverage/annual'
import type { ExtraSource } from './coverage/types'
import {
  corroboratedErathDays,
  hasCityFolderDay,
  listingMeetingDay,
} from './listingDates'
import type { ListingRow } from './listingDates'
import {
  hasMeetingRows,
  readMeetingRows,
  tourismCalendar,
} from './listingDatesRows'
import { daysFrom, toDiscovery, validDay } from './policy'
import type { Discovery } from './policy'

export async function discoverListing(
  source: ExtraSource,
  index: number,
  asOfDay: string,
  onProblem?: (message: string) => void,
) {
  if (!validDay(asOfDay)) throw new Error('Invalid reference day.')
  const now = new Date(asOfDay + 'T12:00:00Z')
  let problems = 0
  const report = (message: string) => {
    problems++
    onProblem?.(message)
  }
  const listing =
    index >= 0 && Number.isInteger(index)
      ? source.listings.at(index)
      : undefined
  let rows: ListingRow[]
  if (index === 0 && source.discover) {
    rows = await source.discover(source, now, report)
    if (
      source.slug === 'calcasieu-tourism' &&
      rows.some((row) => !row.meetingDay && !row.dateConflict)
    ) {
      try {
        rows = await tourismCalendar(source, rows)
      } catch {
        report(
          'Could not verify dates on the Visit Lake Charles board calendar.',
        )
      }
    }
  } else if (!listing) {
    throw new Error('Listing no longer exists.')
  } else if (listing.kind === 'html' && listing.url.includes('{year}')) {
    // A January archive can still be missing while December minutes arrive.
    // Check each overlapping year independently and keep successful pages.
    const years = new Set(
      [asOfDay, daysFrom(asOfDay, -65), daysFrom(asOfDay, 45)].map((d) =>
        d.slice(0, 4),
      ),
    )
    rows = []
    let firstFailure: unknown
    for (const year of years) {
      const future = year > asOfDay.slice(0, 4)
      try {
        const page = await listDocuments(
          source,
          listing,
          new Date(year + '-06-01T12:00:00Z'),
          report,
          true,
        )
        // A proposed budget can bear next year's fiscal label. Only a
        // dated hearing or meeting on this archive establishes its year.
        if (source.slug === 'plaquemines-port-budget') {
          for (const row of page) {
            const day = listingMeetingDay(source.slug, row, listing.label)
            if (day) row.meetingDay = day
          }
        }
        const repeated =
          future &&
          source.slug === 'cpra' &&
          page.length > 0 &&
          page.length === rows.length &&
          page.every(
            (file, i) =>
              rows[i].url === file.url &&
              rows[i].meetingDay === file.meetingDay,
          )
        rows.push(...page)
        // CPRA can serve the current archive under next year's URL with a 200.
        if (
          !page.some((row) =>
            (row.meetingDay ?? row.publishedDate)?.startsWith(year + '-'),
          )
        ) {
          if (
            future &&
            !page.length &&
            (await emptyFuturePage(source, listing, year))
          )
            continue
          if (repeated) {
            const upcoming = await coastalCalendar(
              source,
              listing,
              year,
              report,
            )
            if (upcoming) {
              rows.push(...upcoming)
              continue
            }
          }
          report('No dated records from the requested ' + year + ' archive.')
        }
      } catch (error) {
        if (
          future &&
          rows.length &&
          (await unpublishedArchive(source, year, error))
        )
          continue
        firstFailure ??= error
        report('Could not read the ' + year + ' archive.')
      }
    }
    if (!rows.length && firstFailure) throw firstFailure
  } else if (
    source.slug === 'bossier-police-jury' &&
    listing.kind === 'html' &&
    index === 0
  ) {
    // The parish uses both "regular-agenda" and "regular-meeting-agenda".
    const match =
      /\/docs\/default-source\/police-jury\/meeting-documents\/meeting-agendas\/[^ ]*(?:regular-(?:meeting-)?agenda|finance-committee|waterworks)[^ ]*\.pdf/i
    rows = await listDocuments(source, { ...listing, match }, now, report, true)
  } else if (listing.kind === 'html' && hasMeetingRows(source.slug, index)) {
    rows = await readMeetingRows(source, listing)
  } else {
    rows = await listDocuments(source, listing, now, report, true)
  }
  const documents = new Map<string, Discovery>()
  const erathDays =
    source.slug === 'vermilion-erath' ? corroboratedErathDays(rows) : undefined
  for (const row of rows) {
    const doc = toDiscovery(source, row)
    if (!doc) {
      report('Invalid listing record.')
      continue
    }
    // The generic filename parser cannot break a tie between conflicting
    // official dates. Keep these records in the undated review queue.
    if (row.dateConflict) {
      delete doc.meetingDay
      delete doc.publishedDate
      const confirmed = erathDays?.get(row)
      if (confirmed) doc.meetingDay = confirmed
    } else if (
      doc.recordKind === 'minutes' &&
      hasCityFolderDay(source.slug, row)
    ) {
      const day = listingMeetingDay(source.slug, {
        ...row,
        meetingDay: undefined,
      })
      if (day) doc.meetingDay = day
      else {
        delete doc.meetingDay
        report('City minutes lack a consistent meeting date.')
      }
    } else if (!doc.meetingDay) {
      const day = listingMeetingDay(source.slug, row, listing?.label)
      if (day) doc.meetingDay = day
    }
    // Meeting minutes record past sessions. When no corroborated meetingDay was
    // established (e.g. a listing typo like "October 14, 2027" on
    // MINUTES-OCTOBER142026.pdf where label and filename conflict), never keep
    // a future date hint that would mark past minutes as upcoming.
    if (doc.recordKind === 'minutes' && !doc.meetingDay) {
      if (doc.publishedDate && doc.publishedDate > asOfDay)
        delete doc.publishedDate
      if (doc.postedDay && doc.postedDay > asOfDay) delete doc.postedDay
      if (doc.revisedDay && doc.revisedDay > asOfDay) delete doc.revisedDay
    }
    if (!documents.has(doc.url)) documents.set(doc.url, doc)
  }
  const result = [...documents.values()]
  // West Monroe's Agenda Center still lists other boards. That does not
  // establish that this twice-monthly board's records are up to date.
  if (source.slug === 'ouachita-west-monroe') {
    const cutoff = daysFrom(asOfDay, -65)
    if (!result.some((doc) => doc.meetingDay && doc.meetingDay >= cutoff)) {
      report('No recent Board of Aldermen meeting on the West Monroe listing.')
    }
  }
  if (!result.length) report('No matching documents.')
  return { documents: result, incomplete: problems > 0 }
}
