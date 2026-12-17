import type { AlertReceipt } from './alerts'
import { manageUrl, receiptUrl } from './alertEmails'
import { renderEmail, safeUrl } from './templates'

export function releasedTemplate(
  alerts: Array<{ receipt: AlertReceipt; correction: boolean }>,
  weekly: boolean,
  manage: string,
  unsubscribe: string,
) {
  const siteUrl = 'https://www.publicparish.com'
  const records = alerts.map(({ receipt, correction }) => ({
    headline: receipt.headline,
    stamp: [correction ? 'Correction' : '', receipt.place, receipt.status]
      .filter(Boolean)
      .join(' · '),
    summary:
      receipt.moneySummary === receipt.headline ? '' : receipt.moneySummary,
    receiptUrl: receiptUrl(siteUrl, receipt.slug),
    sourceUrl: safeUrl(receipt.sourceUrl) ?? undefined,
  }))
  const count = records.length === 1 ? '1 update' : records.length + ' updates'
  const title = weekly ? count + ' this week' : count + ' on Public Parish'
  const subject = weekly
    ? 'Your Public Parish week: ' + count
    : records.length === 1
      ? (alerts[0].correction ? 'Correction: ' : 'New receipt: ') +
        records[0].headline
      : title
  const footer = weekly
    ? 'You chose the Monday roundup for questions, places or trackers you follow.'
    : 'You chose instant alerts for questions, places or trackers you follow.'
  const links = [
    { label: 'Manage alerts', href: manageUrl(siteUrl, manage) },
    {
      label: 'Unsubscribe',
      href: siteUrl + '/email/unsubscribe/' + encodeURIComponent(unsubscribe),
    },
  ]
  return {
    subject: subject.replace(/[\r\n]+/g, ' ').slice(0, 150),
    text: [
      title,
      ...records.map((record) =>
        [
          record.stamp,
          record.headline,
          record.summary,
          'Read the receipt: ' + record.receiptUrl,
          record.sourceUrl && 'Official record: ' + record.sourceUrl,
          'Report an error: ' + record.receiptUrl + '#correction',
        ]
          .filter(Boolean)
          .join('\n'),
      ),
      footer,
      ...links.map((link) => link.label + ': ' + link.href),
    ].join('\n\n'),
    html: renderEmail({
      siteUrl,
      title,
      preview: records[0].headline,
      records,
      footer,
      footerLinks: links,
      edition: weekly ? 'Monday roundup' : 'Instant alert',
    }),
  }
}
