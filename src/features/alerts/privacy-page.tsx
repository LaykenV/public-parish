import { PageTitle } from '../../components/section'
import { CONTACT_EMAIL } from '../../lib/labels'

const sections = [
  {
    title: 'On this device',
    body: [
      'Your browser remembers your parish, saved receipts and theme. It also stores a random ID so we can limit repeated questions and error reports. Clearing site data removes these choices and the ID.',
      'Only the owner signs in with Google to manage the site.',
    ],
  },
  {
    title: 'Ask and AI',
    body: [
      'We use Google’s AI models to summarize public records and answer questions. A second model checks summaries through OpenRouter. Ask can send your question and relevant records to an AI model. Keep private details out of your question.',
      'We log questions and answers, including questions from email replies. We keep the related receipt IDs, the result, the time and the model used. A code links entries to a browser or email address without listing the address in the log.',
      'We don’t send your subscription address or error reports to the models.',
    ],
  },
  {
    title: 'Email alerts',
    body: [
      'We store your email address in two forms. One is encrypted. The other is a code called a keyed hash, which lets us find your subscriptions. We also keep your alert choices and a record of the emails we send. AgentMail delivers the messages.',
      'The owner can see totals for confirmed addresses with active alerts, current follows and parishes people follow. The report also counts alert emails and Ask replies we queued over seven days. It lists no individual addresses or messages. We don’t track email opens or link clicks.',
      'We delete unconfirmed addresses after 7 days. Unsubscribing stops all email and removes what you follow.',
    ],
  },
  {
    title: 'What stays after delivery',
    body: [
      'Our send queue holds the full address and message, including any sign-up code. An hourly cleanup deletes them and the delivery reports one to two hours after sending. A later delivery report restarts that clock.',
      'For 30 days, we keep delivery status and the IDs of inboxes, threads, messages, delivery reports and replies. These IDs let us handle late complaints and avoid counting a report twice. They don’t contain your address or message. We don’t keep the full email reply in this record.',
    ],
  },
  {
    title: 'Reporting an error',
    body: [
      'The owner gets your description and any reply address by email. The same cleanup schedule applies to that message.',
      'We keep the problem type, the receipt, a code based on your browser ID and the delivery status for 30 days.',
    ],
  },
]

export function PrivacyPage() {
  return (
    <article>
      <PageTitle>Privacy</PageTitle>
      <p className="mt-2 text-[15px] text-ink-soft">
        Last updated December 17, 2026
      </p>
      <p className="lede mt-5">
        You can read Public Parish without an account. We don’t use ad trackers
        or product analytics.
      </p>
      {sections.map((section) => (
        <section className="mt-8" key={section.title}>
          <h2 className="title-section">{section.title}</h2>
          <div className="reading mt-3 space-y-3">
            {section.body.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
          </div>
        </section>
      ))}
      <p className="reading mt-9 border-t border-line pt-5">
        For questions or deletion requests, email{' '}
        <a
          className="[overflow-wrap:anywhere]"
          href={`mailto:${CONTACT_EMAIL}`}
        >
          {CONTACT_EMAIL}
        </a>
        .
      </p>
    </article>
  )
}
