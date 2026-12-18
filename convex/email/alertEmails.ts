import { env } from '../_generated/server'
import type { AlertReceipt } from './alerts'
import { renderEmail, safeUrl } from './templates'

// Copy for the two alert emails. Plain words, dollars first.

export type BuiltEmail = { subject: string; text: string; html: string }

export function siteBase(siteUrl: string): string {
  return siteUrl.trim().replace(/\/$/, '')
}

// Every link and image in an email goes to the public site when
// PUBLIC_SITE_URL is set (prod: https://www.publicparish.com), else to the
// deployment's own site URL.
export function publicSiteBase(siteUrl: string): string {
  return siteBase(env.PUBLIC_SITE_URL ?? '') || siteBase(siteUrl)
}

export function receiptUrl(siteUrl: string, slug: string): string {
  return `${publicSiteBase(siteUrl)}/receipt/${encodeURIComponent(slug)}`
}

export function manageUrl(siteUrl: string, token: string): string {
  return `${publicSiteBase(siteUrl)}/email/manage/${encodeURIComponent(token)}`
}

export const INSTANT_REPLY_LINE =
  'Have a question about this record? Just reply to this email.'
// Only single instant alerts carry the headline Ask needs to match a reply.
const DIGEST_REPLY_LINE =
  'Reply with your question and the headline of the record you mean.'

const INSTANT_WHY =
  'You chose instant alerts for the places or trackers you follow.'
const WEEKLY_WHY =
  'You chose the Monday roundup for the places or trackers you follow.'

function preferences(siteUrl: string, token: string) {
  const managementUrl = manageUrl(siteUrl, token)
  const unsubscribeUrl = `${publicSiteBase(siteUrl)}/email/unsubscribe/${encodeURIComponent(token)}`
  return {
    links: [
      { label: 'Manage alerts', href: managementUrl },
      { label: 'Unsubscribe', href: unsubscribeUrl },
    ],
    text: `Manage alerts: ${managementUrl}\nUnsubscribe: ${unsubscribeUrl}`,
  }
}

function recordForEmail(siteUrl: string, receipt: AlertReceipt) {
  return {
    stamp: `${receipt.place} · ${receipt.status}`,
    headline: receipt.headline,
    summary:
      receipt.moneySummary === receipt.headline ? '' : receipt.moneySummary,
    receiptUrl: receiptUrl(siteUrl, receipt.slug),
    sourceUrl: safeUrl(receipt.sourceUrl) ?? undefined,
  }
}

function recordText(
  record: ReturnType<typeof recordForEmail>,
  bullets: string[] = [],
) {
  return [
    record.stamp,
    record.headline,
    record.summary,
    ...bullets.map((bullet) => `- ${bullet}`),
    `Read the receipt: ${record.receiptUrl}`,
    record.sourceUrl && `Official record: ${record.sourceUrl}`,
    `Report an error: ${record.receiptUrl}#correction`,
  ]
    .filter(Boolean)
    .join('\n')
}

export function instantEmail(
  siteUrl: string,
  receipt: AlertReceipt,
  managementToken: string,
): BuiltEmail {
  const record = recordForEmail(siteUrl, receipt)
  const prefs = preferences(siteUrl, managementToken)
  const bullets = receipt.tldrBullets.filter(
    (line) => line && line !== record.headline && line !== record.summary,
  )
  return {
    subject: `New receipt: ${receipt.headline}`.slice(0, 150),
    text: [
      recordText(record, bullets),
      INSTANT_REPLY_LINE,
      INSTANT_WHY,
      prefs.text,
    ].join('\n\n'),
    html: renderEmail({
      siteUrl: publicSiteBase(siteUrl),
      edition: 'Instant alert',
      stamp: record.stamp,
      title: record.headline,
      preview: record.summary || record.stamp,
      paragraphs: record.summary ? [record.summary] : [],
      bullets,
      primaryRecord: record,
      reply: INSTANT_REPLY_LINE,
      footer: INSTANT_WHY,
      footerLinks: prefs.links,
    }),
  }
}

function digestEmail(
  siteUrl: string,
  receipts: AlertReceipt[],
  managementToken: string,
  kind: 'instant' | 'weekly',
): BuiltEmail {
  const prefs = preferences(siteUrl, managementToken)
  const count =
    receipts.length === 1 ? '1 new receipt' : `${receipts.length} new receipts`
  const records = receipts.map((receipt) => recordForEmail(siteUrl, receipt))
  const top = records[0]?.headline ?? count
  const weekly = kind === 'weekly'
  const why = weekly ? WEEKLY_WHY : INSTANT_WHY
  const title = weekly ? `${count} this week` : count
  return {
    subject: weekly
      ? `Your Public Parish week: ${count}`
      : `${count}: ${top}`.slice(0, 150),
    text: [
      title,
      ...records.map((record) => recordText(record)),
      DIGEST_REPLY_LINE,
      why,
      prefs.text,
    ].join('\n\n'),
    html: renderEmail({
      siteUrl: publicSiteBase(siteUrl),
      edition: weekly ? 'Monday roundup' : 'Instant alert',
      title,
      preview: top,
      records,
      reply: DIGEST_REPLY_LINE,
      footer: why,
      footerLinks: prefs.links,
    }),
  }
}

// Keep the single-receipt subject so Ask can match a reply to that receipt.
export function instantBatchEmail(
  siteUrl: string,
  receipts: AlertReceipt[],
  managementToken: string,
): BuiltEmail {
  return receipts.length === 1
    ? instantEmail(siteUrl, receipts[0], managementToken)
    : digestEmail(siteUrl, receipts, managementToken, 'instant')
}

export function weeklyEmail(
  siteUrl: string,
  receipts: AlertReceipt[],
  managementToken: string,
): BuiltEmail {
  return digestEmail(siteUrl, receipts, managementToken, 'weekly')
}
