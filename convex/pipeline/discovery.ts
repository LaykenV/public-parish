import { listDocuments } from '../sources/adapters'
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
      try {
        const page = await listDocuments(
          source,
          listing,
          new Date(year + '-06-01T12:00:00Z'),
          report,
          true,
        )
        // CPRA can serve the current archive under next year's URL with a 200.
        if (
          !page.some((row) =>
            (row.meetingDay ?? row.publishedDate)?.startsWith(year + '-'),
          )
        ) {
          report('No dated records from the requested ' + year + ' archive.')
        }
        rows.push(...page)
      } catch (error) {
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
