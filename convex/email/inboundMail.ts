import { chicagoDay } from '../../src/lib/chicago-day'
import { answerForDay } from '../../src/lib/receipt-display'
import type { AskResult } from '../ask'
import type { BuiltEmail } from './alertEmails'
import { renderEmail, safeUrl } from './templates'

// Pure helpers for replies that reach the alerts inbox: who sent it, whether
// a machine sent it, the question inside it, and the answer email. No
// database and no network, so the tests can cover every branch.

export const MAX_QUESTION_CHARS = 300
export const MIN_QUESTION_CHARS = 3

export const FOLLOW_UP_LINE =
  'Have a follow-up question? Just reply to this email.'
export const BACKGROUND_NOTE =
  'General background on how Louisiana government works. No record on file is cited.'

// The part of an AgentMail message payload this code reads. Every field is
// checked before use, since the webhook body is untrusted.
export type InboundMessage = {
  inbox_id?: unknown
  message_id?: unknown
  from?: unknown
  subject?: unknown
  text?: unknown
  html?: unknown
  extracted_text?: unknown
  labels?: unknown
  headers?: unknown
}

const ADDRESS_PATTERN = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/

const str = (value: unknown): string => (typeof value === 'string' ? value : '')

// "Jane <jane@example.com>" or "jane@example.com" to "jane@example.com".
export function senderAddress(from: unknown): string | null {
  const raw = Array.isArray(from) ? str(from[0]) : str(from)
  const bracketed = /<([^<>]+)>\s*$/.exec(raw)
  const address = (bracketed ? bracketed[1] : raw).trim().toLowerCase()
  return address.length <= 254 && ADDRESS_PATTERN.test(address) ? address : null
}

const AUTOMATED_LOCAL_PART =
  /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounces?|auto-?reply|autoresponder)([+._-].*)?$/
const AUTOMATED_SUBJECT =
  /^\s*(automatic reply|auto(matic)?[- ]?reply|autoreply|out of (the )?office|delivery status notification|undeliverable|undelivered mail|mail delivery (failed|subsystem)|returned mail|failure notice)\b/i

function header(headers: unknown, name: string): string {
  if (!headers || typeof headers !== 'object') return ''
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) {
      return Array.isArray(value) ? str(value[0]) : str(value)
    }
  }
  return ''
}

// Why this message came from a machine or from Public Parish itself, or null
// when a person seems to have written it. ownAddresses are the inbox
// addresses Public Parish sends from.
export function automatedReason(
  message: InboundMessage,
  sender: string,
  ownAddresses: ReadonlyArray<string>,
): string | null {
  const own = ownAddresses.map((address) => address.trim().toLowerCase())
  if (own.includes(sender)) return 'own_address'
  const localPart = sender.split('@')[0] ?? ''
  if (AUTOMATED_LOCAL_PART.test(localPart) || localPart.includes('bounce')) {
    return 'automated_sender'
  }
  const subject = str(message.subject)
  if (AUTOMATED_SUBJECT.test(subject) || /out of office/i.test(subject)) {
    return 'auto_reply'
  }
  const autoSubmitted = header(message.headers, 'auto-submitted').toLowerCase()
  if (autoSubmitted && autoSubmitted !== 'no') return 'auto_reply'
  if (
    header(message.headers, 'x-autoreply') ||
    header(message.headers, 'x-autorespond')
  ) {
    return 'auto_reply'
  }
  const precedence = header(message.headers, 'precedence').toLowerCase()
  if (['bulk', 'junk', 'list', 'auto_reply'].includes(precedence)) {
    return 'auto_reply'
  }
  const labels = Array.isArray(message.labels) ? message.labels : []
  if (labels.some((label) => str(label).toLowerCase() === 'spam')) {
    return 'spam'
  }
  return null
}

// Rough HTML to text, for a message with no plain-text part. Quoted blocks
// go first so they never reach the question.
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, '')
    .replace(/<div[^>]*class="[^"]*gmail_quote[\s\S]*$/i, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

// Lines that start the quoted email or a signature. Everything after one is
// dropped.
const CUT_LINE = [
  /^-{2,}\s*original message\s*-{2,}$/i,
  /^_{10,}$/,
  /^-- ?$/,
  /^sent from my /i,
  /^get outlook for /i,
]

// The resident's own words: no quoted email and no signature.
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const kept: Array<string> = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const trimmed = line.trim()
    if (CUT_LINE.some((pattern) => pattern.test(trimmed))) break
    // Outlook's quoted header: "From: ..." then "Sent:", "Date:" or "To:".
    if (
      /^from:\s.+/i.test(trimmed) &&
      /^(sent|date|to):\s/i.test(lines[index + 1]?.trim() ?? '')
    ) {
      break
    }
    // "On Mon, Dec 7, 2026, Public Parish <alerts@...> wrote:" can wrap.
    if (/^on\s.+/i.test(trimmed)) {
      const joined = `${trimmed} ${lines[index + 1]?.trim() ?? ''}`
      if (/wrote:\s*$/i.test(trimmed) || /^on\s.+wrote:\s*$/i.test(joined)) {
        break
      }
    }
    if (trimmed.startsWith('>')) continue
    kept.push(line)
  }
  return kept.join('\n').trim()
}

// Short and on one line, cut at a word.
function clampQuestion(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= MAX_QUESTION_CHARS) return flat
  const cut = flat.slice(0, MAX_QUESTION_CHARS)
  const space = cut.lastIndexOf(' ')
  return (space > MAX_QUESTION_CHARS / 2 ? cut.slice(0, space) : cut).trim()
}

// The question in a reply. AgentMail's extracted_text already drops the
// quoted email. Without it, the plain text (or the HTML as text) is cleaned
// here.
export function extractQuestion(message: InboundMessage): string {
  const extracted = str(message.extracted_text)
  const body =
    extracted.trim().length > 0
      ? extracted
      : str(message.text).trim().length > 0
        ? str(message.text)
        : htmlToText(str(message.html))
  return clampQuestion(stripQuoted(body))
}

export function isUnsubscribeCommand(text: string): boolean {
  return /^(unsubscribe|stop|cancel)( me| all| emails?)?[.!]*$/i.test(
    text.trim(),
  )
}

export function stripReplyPrefixes(subject: string): string {
  let current = subject.trim()
  for (;;) {
    const next = current.replace(/^(re|fwd?|aw|sv)\s*(\[\d+\])?\s*:\s*/i, '')
    if (next === current) return current
    current = next
  }
}

const INSTANT_PREFIX = 'New receipt:'

// The headline in "Re: New receipt: <headline>", or null for any other
// subject. Mail clients may fold whitespace, so it is collapsed.
export function receiptHeadlineFromSubject(subject: unknown): string | null {
  const cleaned = stripReplyPrefixes(str(subject)).replace(/\s+/g, ' ')
  if (!cleaned.startsWith(INSTANT_PREFIX)) return null
  const headline = cleaned.slice(INSTANT_PREFIX.length).trim()
  return headline.length > 0 ? headline : null
}

// True when an instant alert for this headline would carry this subject.
// Alert subjects are cut at 150 characters, so a long headline matches on
// what survived the cut.
export function subjectMatchesHeadline(
  subjectHeadline: string,
  receiptHeadline: string,
): boolean {
  const sent = `${INSTANT_PREFIX} ${receiptHeadline}`
    .slice(0, 150)
    .replace(/\s+/g, ' ')
    .trim()
  return sent === `${INSTANT_PREFIX} ${subjectHeadline}`.trim()
}

// The answer, the records it cites (or the background note), the question,
// and a line inviting a follow-up.
export function askReplyEmail(
  siteBase: string,
  question: string,
  result: AskResult,
): BuiltEmail {
  const answer = answerForDay(result, chicagoDay())
  const background =
    result.outcome === 'answered' && result.citations.length === 0
  // Archived documents have no receipt page. Link the official record once.
  const records = result.citations.map((citation) => ({
    headline: citation.headline,
    receiptUrl: citation.slug
      ? (safeUrl(citation.receiptUrl) ?? undefined)
      : undefined,
    sourceUrl: safeUrl(citation.pdfUrl) ?? undefined,
  }))
  const cited = records.map((record) =>
    [
      record.headline,
      record.receiptUrl && `Receipt: ${record.receiptUrl}`,
      record.sourceUrl && `Official record: ${record.sourceUrl}`,
      record.receiptUrl && `Report an error: ${record.receiptUrl}#correction`,
    ]
      .filter(Boolean)
      .join('\n'),
  )
  const sources =
    cited.length > 0
      ? ['Records cited:', ...cited]
      : background
        ? [BACKGROUND_NOTE]
        : []
  const asked = `You asked: "${question}"`
  const askPage = `${siteBase}/ask`
  return {
    subject: 'Your Public Parish answer',
    text: [
      answer,
      '',
      ...sources.flatMap((item) => [item, '']),
      asked,
      '',
      ...(records.length ? [] : [`Ask on Public Parish: ${askPage}`, '']),
      FOLLOW_UP_LINE,
    ].join('\n'),
    html: renderEmail({
      siteUrl: siteBase,
      edition: 'Ask Public Parish',
      title: question,
      preview: answer,
      paragraphs: background ? [answer, BACKGROUND_NOTE] : [answer],
      recordsHeading: records.length ? 'Records cited' : undefined,
      records,
      reply: FOLLOW_UP_LINE,
      action: records.length
        ? undefined
        : { label: 'Ask on Public Parish', href: askPage },
    }),
  }
}

// Sent when Ask could not run: the model failed, the allowance ran out, or
// too many questions came in at once.
export function askFallbackEmail(siteBase: string): BuiltEmail {
  const askPage = `${siteBase}/ask`
  const title = 'We couldn’t answer by email'
  const line = 'Try asking your question again on Public Parish.'
  return {
    subject: 'Your Public Parish question',
    text: [title, line, '', askPage].join('\n'),
    html: renderEmail({
      siteUrl: siteBase,
      edition: 'Ask Public Parish',
      title,
      preview: line,
      paragraphs: [line],
      action: { label: 'Ask on Public Parish', href: askPage },
    }),
  }
}

export function unsubscribedEmail(siteBase: string): BuiltEmail {
  const line = 'You’ll no longer get instant alerts or the Monday roundup.'
  const again = `To follow something again, sign up at ${siteBase}/following`
  return {
    subject: 'You are unsubscribed',
    text: ['You are unsubscribed.', line, '', again].join('\n'),
    html: renderEmail({
      siteUrl: siteBase,
      edition: 'Email alerts',
      title: 'You are unsubscribed',
      preview: line,
      paragraphs: [line],
      footerLinks: [{ label: 'Sign up again', href: `${siteBase}/following` }],
    }),
  }
}
