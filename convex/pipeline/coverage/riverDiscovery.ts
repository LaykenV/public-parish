import { extractPublishedDate, listDocuments } from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import { missingCouncilFiles } from './riverGranicus'
import { getJson, object } from './shared'
import type { Discover, Report } from './shared'

type Client = 'cityofno' | 'norta'

const UUID_PDF = /^[\da-f-]{36}\.pdf$/i
const MINUTES_WORD = /\bminutes\b/i
const SHORT_DOT_DATE = /\b(\d{1,2})[./](\d{1,2})[./](\d\d)\b/g
const LEGISTAR_ID = /^legistar:(\d+)$/
const CONTRACT_PDF = /^pdfs\/([^/\\]+\.pdf)$/i

export function packetFiles(
  client: Client,
  meeting: FoundDocument,
  items: unknown,
  report: Report,
): FoundDocument[] {
  if (!Array.isArray(items)) throw new Error('Missing Legistar items.')
  if (items.length > 600) report('Event item limit reached.')
  const files: FoundDocument[] = []
  const prefix = `https://${client}.legistar1.com/${client}/attachments/`
  for (const item of items.slice(0, 600)) {
    if (
      !object(item) ||
      typeof item.EventItemEventId !== 'number' ||
      `legistar:${item.EventItemEventId}` !== meeting.officialId ||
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
        !UUID_PDF.test(url.slice(prefix.length))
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
      const minutes = MINUTES_WORD.test(caption)
      const day = minutes
        ? extractPublishedDate(
            '',
            caption.replace(SHORT_DOT_DATE, '$1-$2-20$3'),
          )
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
  const bodyFilter =
    client === 'cityofno' ? /^City Council$/i : /^Board of Commissioners$/i
  return async (source, now, report) => {
    const meetings = await listDocuments(
      source,
      { kind: 'legistar_json', client, label: source.name, bodyFilter },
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
      const id = LEGISTAR_ID.exec(meeting.officialId ?? '')?.[1]
      if (!id) {
        report('Missing Legistar event number.')
        continue
      }
      try {
        const url = `https://webapi.legistar.com/v1/${client}/events/${id}/eventitems?Attachments=1`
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

export function contractFiles(rows: unknown, report: Report) {
  if (!Array.isArray(rows)) throw new Error('Missing city contracts list.')
  const docs = new Map<string, FoundDocument>()
  if (rows.length > 600) report('Active contract limit reached.')
  for (const row of rows.slice(0, 600)) {
    const path =
      object(row) && typeof row.hyperlink === 'string' ? row.hyperlink : ''
    const name = CONTRACT_PDF.exec(path)?.[1]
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
