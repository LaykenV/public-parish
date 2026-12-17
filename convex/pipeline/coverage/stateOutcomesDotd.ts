import type { FoundDocument } from '../../sources/adapters'
import type { Discover, Report } from './riverFetch'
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

const series = [
  ['NoticeToContractors', 'bidsadvn', 'an', 'Notice to contractors'],
  ['Addenda', 'bidsadde', 'ad', 'Letting addenda'],
  ['LettingResults', 'bidsresl', 'br', 'Bid results'],
  ['BidTabs', 'bidstabs', 'bt', 'Bid tabulations'],
] as const
type Series = (typeof series)[number]
type Letting = {
  day: string
  office: string
  code: Series[2]
  document: FoundDocument
}
type Page = Awaited<ReturnType<IndexReader>>
const MAX_PAGES = 4
const MAX_DETAILS = 64
const MAX_FILES = 600

function entry(
  root: string,
  group: Series,
  node: Element,
  report: Report,
): Letting | undefined {
  const [, folder, code, title] = group
  const path =
    node.tagName === 'option'
      ? attr(node, 'value').replace(/^~\//, '')
      : attr(node, 'href')
  const file = /^([a-z]+)\/([a-z]{2})(hq|\d{2})(20\d{6})\.aspx$/i.exec(path)
  const [date, ...where] = label(node).split(' ')
  const day = usDay(date)
  if (
    !file ||
    !day ||
    !where.length ||
    file[1] !== folder ||
    file[2] !== code ||
    file[4] !== day.replaceAll('-', '')
  ) {
    report('Invalid DOTD listing record or conflicting date.')
    return
  }
  const office = file[3]
  return {
    day,
    office,
    code,
    document: {
      url: new URL(path, root).href,
      title: ['DOTD', title, where.join(' ').slice(0, 100), day].join(' · '),
      meetingDay: day,
      officialId: ['dotd', code, office, day].join(':'),
      recordKind: 'other',
    },
  }
}

// The public archive pages use the standard ASP.NET grid postback. Only
// return the form state to this same archive. Never run script from a link.
const grid = 'ctl00$ContentPlaceHolder2$gvConstructionArchive'

function nextPage(page: Page, number: number) {
  const form = new URLSearchParams({
    __EVENTTARGET: grid,
    __EVENTARGUMENT: 'Page$' + number,
  })
  for (const field of elements(page, 'input')) {
    const name = attr(field, 'name')
    if (
      ['__VIEWSTATE', '__VIEWSTATEGENERATOR', '__EVENTVALIDATION'].includes(
        name,
      ) &&
      attr(field, 'type') === 'hidden'
    )
      form.set(name, attr(field, 'value'))
  }
  if (!form.get('__VIEWSTATE') || !form.get('__EVENTVALIDATION'))
    throw new Error('Missing archive paging form.')
  return form
}

async function supplement(
  root: string,
  group: Series,
  read: IndexReader,
  start: string,
  records: Map<string, Letting>,
  report: Report,
) {
  const url = root + 'constructionArchive.aspx?folder=~%2F' + group[1]
  let form: URLSearchParams | undefined
  const seen = new Set<string>()
  for (let number = 1; number <= MAX_PAGES; number++) {
    const page = await read(url, form)
    const table = elements(page, 'table').find(
      (t) => attr(t, 'id') === 'ContentPlaceHolder2_gvConstructionArchive',
    )
    if (!table) throw new Error('Missing DOTD archive.')
    let count = 0,
      older = false,
      next = false
    for (const a of elements(table, 'a')) {
      const href = attr(a, 'href')
      if (href.startsWith('javascript:')) {
        if (
          href ===
          "javascript:__doPostBack('" + grid + "','Page$" + (number + 1) + "')"
        )
          next = true
        continue
      }
      const record = entry(root, group, a, report)
      if (!record) continue
      const key = record.document.url
      if (seen.has(key))
        report('DOTD archive repeated a record during pagination.')
      else count++
      seen.add(key)
      if (record.day < start) older = true
      else records.set(key, record)
    }
    if (!count) throw new Error('Empty or repeated DOTD archive page.')
    if (older) return
    if (!next) {
      if (count >= 40) report('Could not verify DOTD archive pagination.')
      return
    }
    form = nextPage(page, number + 1)
  }
  report('DOTD archive page limit reached.')
}

function matchesHeading(page: Page, letting: Letting) {
  const header = elements(page, 'span').find(
    (s) => attr(s, 'id') === 'PageTitle_lblTitle',
  )
  if (!header) return false
  const heading = /^(Bid Tabulations for the )?Letting of (\S+) (.+)$/i.exec(
    label(header),
  )
  if (
    !heading ||
    usDay(heading[2]) !== letting.day ||
    !!heading[1] !== (letting.code === 'bt')
  )
    return false
  // A section at headquarters uses the section number in the LetId.
  const office =
    /^(?:in District |LA DOTD Headquarters Section\()(\d{2})\b/i.exec(
      heading[3],
    )
  return (
    (office?.[1] ?? (heading[3] === 'LA DOTD Headquarters' ? 'hq' : '')) ===
    letting.office
  )
}

function noDetail(a: Element) {
  let parent = a.parentNode
  while (parent && 'tagName' in parent) {
    if (parent.tagName === 'td')
      return /All Bids Rejected|No Apparent Low Bidder For This Proposal/i.test(
        label(parent),
      )
    parent = parent.parentNode
  }
  return false
}

function* proposals(page: Page, letting: Letting, report: Report) {
  const { day, office, code, document } = letting
  if (!matchesHeading(page, letting)) {
    report('DOTD letting date or office does not match the listing.')
    return
  }
  const date = day.replaceAll('-', '')
  const letId = office === 'hq' ? date : office + date.slice(2)
  const tabs = code === 'bt'
  let count = 0
  for (const link of elements(page, 'a')) {
    const href = attr(link, 'href')
    if (
      tabs
        ? !/_tabsLink_\d+$/.test(attr(link, 'id')) &&
          !href.includes('btitems.aspx')
        : !href.includes('ntcItems.aspx') && !/^Proposal:/i.test(label(link))
    )
      continue
    count++
    if (tabs && !href && noDetail(link)) continue
    const id = label(link).replace(/^Proposal:\s*/i, '')
    // Preserve the proposal number, including any relet suffix. A bare
    // proposal label with no link is never a license to invent a URL.
    const expected = tabs
      ? 'tabulations/btitems.aspx?LetId=' + letId + '&propid=' + id
      : 'includes/ntcItems.aspx?Let=' + letId + '&Prop=' + id + '&Purp=P'
    if (!/^[A-Z0-9][A-Z0-9.-]{1,39}$/.test(id) || href !== expected) {
      report('DOTD proposal link does not match its letting or proposal.')
      continue
    }
    yield {
      url: new URL(href, document.url).href,
      title:
        document.title +
        ' · Proposal ' +
        id +
        (tabs ? ' item bids' : ' item quantities'),
      officialId: document.officialId + ':' + id,
      meetingDay: day,
      recordKind: 'other' as const,
    }
  }
  if (!count) report('DOTD listed a letting with no proposal rows.')
}

export const discoverLettings: Discover = async (source, now, report) => {
  const { rootUrl } = source
  const { today, start } = windowDays(now)
  const read = indexReader(rootUrl, 1024 * 1024)
  const menus = elements(await read(rootUrl), 'select')
  const records = new Map<string, Letting>()
  const archives: Series[] = []
  for (const group of series) {
    const menu = menus.find((s) =>
      attr(s, 'id').endsWith('_' + group[0] + '_ddlLettingDocuments'),
    )
    const options = menu ? elements(menu, 'option') : []
    if (!menu || (!options.length && group[2] !== 'ad'))
      report('Missing DOTD ' + group[3] + ' listing.')
    let older = false
    for (const option of options) {
      const row = entry(rootUrl, group, option, report)
      if (!row) continue
      if (row.day < start) older = true
      else records.set(row.document.url, row)
    }
    // DOTD can omit headquarters notices from the middle of its menu.
    // Use the archive until it crosses the start of the requested window.
    if (!older || options.length >= 50) archives.push(group)
  }
  const apparent = menus.find((s) =>
    attr(s, 'id').endsWith('_ApparentBidResults_ddlLettingDocuments'),
  )
  if (apparent && elements(apparent, 'option').some((o) => attr(o, 'value')))
    report('DOTD has separate apparent results to check.')

  let stopped = false
  for (const group of archives) {
    try {
      await supplement(rootUrl, group, read, start, records, report)
    } catch (error) {
      if (error instanceof IndexStop) {
        report(error.message)
        stopped = true
        break
      }
      report('Could not finish DOTD ' + group[3] + ' archive pagination.')
    }
  }
  const sorted = [...records.values()].sort((a, b) =>
    b.day.localeCompare(a.day),
  )
  const files = new Map(sorted.map(({ document }) => [document.url, document]))
  let checked = 0
  for (const letting of sorted) {
    if (stopped) break
    if (
      letting.code !== 'bt' &&
      !(letting.code === 'an' && letting.day >= today)
    )
      continue
    if (checked++ >= MAX_DETAILS || files.size >= MAX_FILES) {
      report('DOTD proposal page limit reached.')
      break
    }
    try {
      const page = await read(letting.document.url)
      for (const doc of proposals(page, letting, report)) {
        if (files.size >= MAX_FILES) {
          report('DOTD file limit reached.')
          break
        }
        files.set(doc.url, doc)
      }
    } catch (error) {
      if (error instanceof IndexStop) {
        report(error.message)
        break
      }
      report('Could not read all DOTD proposal links.')
    }
  }
  if (files.size > MAX_FILES) report('DOTD listing limit reached.')
  return [...files.values()].slice(0, MAX_FILES)
}
