import { expect, test, vi } from 'vitest'
import { instantEmail, weeklyEmail } from './alertEmails'
import { askReplyEmail } from './inboundMail'
import { verificationEmail } from './templates'

const site = 'https://example.org'
const receipt = {
  slug: 'pumps',
  place: 'Cypress Parish',
  status: 'Proposed',
  headline: 'Water bills could rise by $4 a month',
  moneySummary: 'A $32 bill would rise to $36.',
  tldrBullets: ['The board plans to replace two pumps.'],
  sourceUrl: 'https://example.org/record?a=1&b=2',
}

test('the alert separates evidence and preferences, with the same links in plain text', () => {
  vi.stubEnv('PUBLIC_SITE_URL', site)
  try {
    const { html, text } = instantEmail(site, receipt, 'a/b')
    for (const path of [
      'receipt/pumps',
      'email/manage/a%2Fb',
      'email/unsubscribe/a%2Fb',
    ]) {
      expect(html).toContain(`href="${site}/${path}"`)
      expect(text).toContain(`${site}/${path}`)
    }
    expect(html).toContain('href="https://example.org/record?a=1&amp;b=2"')
    expect(html).toContain('>Official record</a>')
    expect(html).toContain('>$4</span>')
    expect(html).toContain('<li ')
    expect(text).toContain(receipt.sourceUrl)
  } finally {
    vi.unstubAllEnvs()
  }
})

test('even a one-item roundup needs the reader to identify the record in a reply', () => {
  const { html, text } = weeklyEmail(site, [receipt], 'token')
  for (const body of [html, text]) {
    expect(body).toContain('Reply with your question and the headline')
    expect(body).not.toContain('about this record?')
  }
})

test('the roundup escapes record text and skips missing or unsafe sources', () => {
  const { html, text } = weeklyEmail(
    site,
    [
      {
        ...receipt,
        headline: '<img src=x> & $6',
        sourceUrl: 'javascript:alert(1)',
      },
      { ...receipt, sourceUrl: '' },
      { ...receipt, sourceUrl: 'https://user:pass@example.org' },
    ],
    'token',
  )
  expect(html).toContain('&lt;img src=x&gt; &amp;')
  expect(html).not.toContain('<img src=x>')
  expect(html.match(/<h2 /g)).toHaveLength(3)
  expect(html + text).not.toMatch(/javascript:|user:pass|Official record/)
})

test('Ask links an archived document once without calling it a receipt', () => {
  const url = site + '/archive.pdf'
  const { html, text } = askReplyEmail(site, 'Is this <final>?', {
    outcome: 'answered',
    answer: 'The board has not voted.',
    citations: [
      {
        slug: '',
        headline: 'Water board agenda',
        receiptUrl: url,
        pdfUrl: url,
        quote: 'Proposed rate',
      },
    ],
  })
  expect(html).toContain('Is this &lt;final&gt;?')
  expect(html.split(url)).toHaveLength(2)
  expect(text.split(url)).toHaveLength(2)
  expect(html + text).not.toMatch(/Read the receipt|Receipt:/)
})

test('a verification code stays in one piece and out of the inbox preview', () => {
  const { html, text, subject } = verificationEmail(site, '024680')
  expect(html).toContain('>024680</p>')
  expect(text).toContain('024680')
  expect(html).toContain('10 minutes')
  expect(subject + html.split('<table')[0]).not.toContain('024680')
})
