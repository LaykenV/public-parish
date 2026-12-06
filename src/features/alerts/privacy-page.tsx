import { PageTitle, Section } from '../../components/section'
import { CONTACT_EMAIL } from '../../lib/labels'

const sections = [
  {
    title: 'Reading receipts',
    body: 'You can read every page without an account. Public Parish does not run ad trackers or product analytics.',
  },
  {
    title: 'Email alerts',
    body: [
      'If you sign up for alerts, your subscriber record holds a keyed hash of your email address and an encrypted copy of it, not the plain address. It also holds what you follow, how often you want email, and a record of each email sent to you. AgentMail sends the email.',
      'To send a message, the plain address and the message, including any sign-up code, wait in an email send queue. A cleanup runs every hour. It deletes the queued address and message once the send has been finished for an hour, so within about two hours. A delivery report that arrives later restarts that clock, so the copy stays until one to two hours after the last report. Delivery reports are cleared on the same hourly schedule. We do not store the text of replies sent to us.',
      'After cleanup, what stays for 30 days is the inbox, thread, and message IDs AgentMail gave each email, its delivery status, and the ID of each delivery report or reply, so a late bounce or complaint still counts and a repeated report is not stored twice. None of these hold your address or the message. An address that never confirms its code is deleted after 7 days. Unsubscribing stops all email and removes what you followed.',
    ],
  },
  {
    title: 'Reporting an error',
    body: 'When you report a problem with a receipt, your description and any reply address go to the owner by email. While that email sends, they wait in the same send queue and are deleted on the same hourly schedule. After that, the database keeps only the problem type, the receipt, a hash of a random browser token used to limit abuse, and delivery status. That record is deleted after 30 days.',
  },
  {
    title: 'Owner sign-in',
    body: 'Only the owner signs in, with Google, to run the studio pages. Readers never need an account.',
  },
  {
    title: 'AI processing',
    body: 'Public records are summarized by AI models through the Convex AI Gateway. Your email address and reports are never sent to those models.',
  },
]

export function PrivacyPage() {
  return (
    <article>
      <PageTitle>Privacy</PageTitle>
      <p className="mt-2 text-[15px] text-ink-soft">
        Last updated December 6, 2026
      </p>
      <p className="lede mt-6">
        Public Parish publishes what government does with public money. It does
        not publish anything about you.
      </p>
      {sections.map((section) => (
        <Section className="mt-10" key={section.title} title={section.title}>
          <div className="reading space-y-4">
            {[section.body].flat().map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
          </div>
        </Section>
      ))}
      <p className="panel reading mt-12 p-5">
        Questions or deletion requests:{' '}
        <a
          className="[overflow-wrap:anywhere]"
          href={`mailto:${CONTACT_EMAIL}`}
        >
          {CONTACT_EMAIL}
        </a>
      </p>
    </article>
  )
}
