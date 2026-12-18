import {
  documentLinks,
  extractPublishedDate,
  listDocuments,
} from '../../sources/adapters'
import type { FoundDocument } from '../../sources/adapters'
import type { SourceConfig } from '../../sources/registry'
import { readListing, stripHtml, tableRows } from './shared'
import type { HtmlListing, Report } from './shared'

// A January request still has to succeed. Before January, distinguish an
// unpublished archive from a broken link by checking the publisher's index.
export async function unpublishedArchive(
  source: SourceConfig,
  year: string,
  error: unknown,
  currentHtml?: string,
) {
  if (!(error instanceof Error && /returned HTTP 404\.?$/.test(error.message)))
    return false
  const current = Number(year) - 1
  try {
    if (source.slug === 'plaquemines-port-budget') {
      const url = new URL('/sitemap.xml', source.rootUrl)
      const sitemap = await readListing(source, url.href)
      const prefix = '<loc>' + url.origin + '/public-agendas'
      return (
        sitemap.trimEnd().endsWith('</urlset>') &&
        sitemap.includes(prefix + '</loc>') &&
        sitemap.includes(prefix + '-' + current + '</loc>') &&
        ![...sitemap.matchAll(/<loc>([^<]+)<\/loc>/gi)].some(
          ([, href]) =>
            /agenda|notice|budget/i.test(href) && href.includes(year),
        )
      )
    }
    if (source.slug === 'jlcb') {
      const home = await readListing(source, source.rootUrl)
      const links = documentLinks(
        home,
        source.rootUrl,
        /\/default_Archives\d{4}(?:\.aspx)? /i,
        source.allowedHosts,
      )
      return (
        links.some(
          (link) =>
            link.url.endsWith('/default_Archives' + current + '.aspx') &&
            /Current Meetings & Documents/i.test(link.title),
        ) && !home.includes('default_Archives' + year)
      )
    }
    if (
      source.slug === 'rapides-parish' ||
      source.slug === 'rapides-jury-committees'
    ) {
      const url = 'https://rppj.com/' + current + '-police-jury-meetings/'
      const html = currentHtml ?? (await readListing(source, url))
      const links = documentLinks(
        html,
        url,
        /\/20\d\d-police-jury-meetings\/ 20\d\d\b/,
        source.allowedHosts,
      )
      return (
        links.some((link) => link.url === url) &&
        links.some(
          (link) =>
            link.url === url.replace(String(current), String(current - 1)),
        ) &&
        !html.includes(year + '-police-jury-meetings')
      )
    }
  } catch {
    return false
  }
  return false
}

// CivicPlus returns a category table even before it has any meetings.
// Planning can also have a preliminary agenda before results or minutes.
function emptyCategory(html: string, year: string, planning: boolean) {
  const id = planning ? '12' : '3'
  // A redirect to the multi-board Agenda Center cannot prove this category empty.
  const tables = [...html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)]
  if (tables.length !== 1 || !tables[0][0].includes('id="table' + id + '"'))
    return false
  const body = /<tbody>([\s\S]*?)<\/tbody>/i.exec(tables[0][1])?.[1]
  if (
    !body ||
    !html.includes('id="section' + id + '"') ||
    !html.trimEnd().endsWith('</span>') ||
    !html.includes('changeYear(' + (Number(year) - 1) + ', ' + id + ',') ||
    !html.includes('List of Agendas')
  )
    return false
  if (!body.replace(/<!--[\s\S]*?-->/g, '').trim()) return true
  if (!planning || /\/ViewFile\/Minutes\/|with results/i.test(body))
    return false
  const rows = tableRows(body)
  return (
    rows.length > 0 &&
    rows.length === (body.match(/<tr\b/gi)?.length ?? 0) &&
    rows.every(([, row]) => {
      const meeting = /<h3\b[^>]*id="(_\d{8}-\d+)"/i.exec(row)?.[1]
      return (
        meeting &&
        extractPublishedDate(meeting, '')?.startsWith(year + '-') &&
        row.includes('/AgendaCenter/ViewFile/Agenda/' + meeting + '"') &&
        /<td class="minutes">\s*<\/td>/i.test(row) &&
        />\s*Preliminary Planning Commission Agenda\s*<\/a>/i.test(row)
      )
    })
  )
}

export async function emptyFuturePage(
  source: SourceConfig,
  listing: HtmlListing,
  year: string,
) {
  const ward = source.slug === 'livingston-ward-two-water'
  if (!ward && source.slug !== 'ebr-metro' && source.slug !== 'ebr-planning')
    return false
  const html = await readListing(source, listing.url.replace('{year}', year))
  if (!ward) return emptyCategory(html, year, source.slug === 'ebr-planning')
  const article = /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html)?.[1]
  return (
    !!article &&
    html.includes('Reports in Agenda and Minutes ' + year + '</h1>') &&
    article.includes('data-elementor-type="wp-page"') &&
    !/<a\b|\.pdf\b/i.test(article) &&
    !stripHtml(article)
  )
}

// CPRA silently repeats December's archive when the new archive isn't
// open. Its separate upcoming calendar can already have January files.
export async function coastalCalendar(
  source: SourceConfig,
  listing: HtmlListing,
  year: string,
  report: Report,
): Promise<FoundDocument[] | undefined> {
  const url = new URL('/calendar/', source.rootUrl).href
  const html = await readListing(source, url)
  const current = String(Number(year) - 1)
  if (
    !html.includes('calendarTop currentPage') ||
    !html.includes('/calendar/?y=' + current + '"') ||
    html.includes('/calendar/?y=' + year + '"')
  )
    return
  const events = html.split('<div class="result-content">').slice(1)
  const board = events.some((event) => {
    const heading = event.split('<!-- /result-content-->')[0]
    const date = /<div class="date">([\s\S]*?)<\/div>/.exec(heading)?.[1]
    return (
      date &&
      heading.includes(
        'Coastal Protection and Restoration Authority Board Meeting</h4>',
      ) &&
      extractPublishedDate('', stripHtml(date))?.startsWith(year + '-')
    )
  })
  if (
    !board ||
    events.some((event) => !event.includes('<!-- /result-content-->'))
  )
    return
  const links = documentLinks(html, url, listing.match, source.allowedHosts)
  if (!links.length) return /\.pdf\b/i.test(html) ? undefined : []
  const files = await listDocuments(
    source,
    { ...listing, url },
    new Date(year + '-01-01'),
    report,
    true,
  )
  if (links.some((link) => !files.some((file) => file.url === link.url)))
    report('CPRA calendar files changed during the check.')
  return files
}
