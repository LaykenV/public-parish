import { env } from '../_generated/server'
import { renderEmail } from './templates'

// Copy for the two alert emails. Plain words, dollars first.

export type AlertReceipt = {
  slug: string
  headline: string
  moneySummary: string
  tldrBullets: string[]
  sourceUrl: string
}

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
export const WEEKLY_REPLY_LINE =
  'Have a question about any of these? Just reply to this email.'

const INSTANT_WHY =
  'You get this because you asked for instant alerts on big news for something you follow.'

export function instantEmail(
  siteUrl: string,
  receipt: AlertReceipt,
  managementToken: string,
): BuiltEmail {
  const link = receiptUrl(siteUrl, receipt.slug)
  const manage = manageUrl(siteUrl, managementToken)
  return {
    subject: `New receipt: ${receipt.headline}`.slice(0, 150),
    text: [
      receipt.headline,
      '',
      receipt.moneySummary,
      ...receipt.tldrBullets.map((bullet) => `- ${bullet}`),
      '',
      `Read the receipt: ${link}`,
      `Official record: ${receipt.sourceUrl}`,
      '',
      INSTANT_REPLY_LINE,
      '',
      INSTANT_WHY,
      `Change or stop these emails: ${manage}`,
    ].join('\n'),
    html: renderEmail({
      siteUrl: publicSiteBase(siteUrl),
      eyebrow: 'Public Parish alert',
      title: receipt.headline,
      preview: receipt.moneySummary,
      paragraphs: [receipt.moneySummary, ...receipt.tldrBullets],
      action: { label: 'Read the receipt', href: link },
      details: [
        `Official record: ${receipt.sourceUrl}`,
        INSTANT_REPLY_LINE,
        INSTANT_WHY,
      ],
      managementUrl: manage,
      unsubscribeUrl: manage,
    }),
  }
}

// One instant email per run. A single receipt gets the email above, so a
// reply still finds it by its subject. Several get a short list, hottest
// first; a reply to that goes to plain Ask.
export function instantBatchEmail(
  siteUrl: string,
  receipts: AlertReceipt[],
  managementToken: string,
): BuiltEmail {
  if (receipts.length === 1) {
    return instantEmail(siteUrl, receipts[0], managementToken)
  }
  const manage = manageUrl(siteUrl, managementToken)
  const count = `${receipts.length} new receipts`
  const top = receipts[0]?.headline ?? ''
  const items = receipts.map(
    (receipt) =>
      `${receipt.headline}\n${receipt.moneySummary}\n${receiptUrl(siteUrl, receipt.slug)}`,
  )
  return {
    subject: `${count}: ${top}`.slice(0, 150),
    text: [
      `${count}, biggest first.`,
      '',
      ...items.flatMap((item) => [item, '']),
      WEEKLY_REPLY_LINE,
      '',
      INSTANT_WHY,
      `Change or stop these emails: ${manage}`,
    ].join('\n'),
    html: renderEmail({
      siteUrl: publicSiteBase(siteUrl),
      eyebrow: 'Public Parish alert',
      title: count,
      preview: top,
      paragraphs: items,
      details: [WEEKLY_REPLY_LINE, INSTANT_WHY],
      managementUrl: manage,
      unsubscribeUrl: manage,
    }),
  }
}

export function weeklyEmail(
  siteUrl: string,
  receipts: AlertReceipt[],
  managementToken: string,
): BuiltEmail {
  const manage = manageUrl(siteUrl, managementToken)
  const count =
    receipts.length === 1 ? '1 new receipt' : `${receipts.length} new receipts`
  const items = receipts.map(
    (receipt) =>
      `${receipt.headline}\n${receipt.moneySummary}\n${receiptUrl(siteUrl, receipt.slug)}`,
  )
  const why =
    'These are the newest receipts for the places and trackers you follow, biggest first.'
  return {
    subject: `Your Public Parish week: ${count}`,
    text: [
      `This week: ${count}.`,
      '',
      ...items.flatMap((item) => [item, '']),
      WEEKLY_REPLY_LINE,
      '',
      why,
      `Change or stop these emails: ${manage}`,
    ].join('\n'),
    html: renderEmail({
      siteUrl: publicSiteBase(siteUrl),
      eyebrow: 'Weekly roundup',
      title: `This week: ${count}`,
      preview: receipts[0]?.headline ?? count,
      paragraphs: items,
      details: [WEEKLY_REPLY_LINE, why],
      managementUrl: manage,
      unsubscribeUrl: manage,
    }),
  }
}
