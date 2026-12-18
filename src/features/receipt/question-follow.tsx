import { useQuery } from 'convex/react'
import { api } from '../../../convex/_generated/api'
import { useId, useState } from 'react'

import { AlertSignup } from '../../components/alert-signup'
import { QuestionPreferences } from '../../components/cadence-picker'
import type { QuestionChoices } from '../../components/cadence-picker'
import { Icon } from '../../components/icon'

export function QuestionFollow({
  matterKey,
  question,
}: {
  matterKey: string
  question: string
}) {
  const id = useId()
  const live = useQuery(api.email.matterPublic.alertsEnabled) === true
  return (
    <section
      aria-labelledby={id}
      className="mt-8 border-t border-line pt-5"
      key={matterKey}
    >
      <h2 className="title-section" id={id}>
        {question}
      </h2>
      <p className="mt-2 text-base text-ink-soft" id={`${id}-pause`}>
        {live
          ? 'Choose which changes to get by email and how often.'
          : 'Question alerts are paused. You can still save your email choices.'}
      </p>
      <details className="group">
        <summary
          aria-describedby={`${id} ${id}-pause`}
          className="paper-link list-none [&::-webkit-details-marker]:hidden"
        >
          <Icon name="alerts" />
          Follow this question
          <span className="group-open:rotate-180">
            <Icon name="down" />
          </span>
        </summary>
        <QuestionSignup matterKey={matterKey} />
      </details>
      <p className="mt-1 flex items-start gap-2 text-sm text-ink-soft">
        <Icon name="saved" />
        Save keeps a link on this device only.
      </p>
    </section>
  )
}

// Closing the disclosure keeps the draft and any code in progress. A new
// question gets a fresh form, even when the router reuses the receipt page.
function QuestionSignup({ matterKey }: { matterKey: string }) {
  const [choices, setChoices] = useState<QuestionChoices>({
    changes: [],
    cadence: 'both',
  })
  return (
    <div className="mt-3 mb-5 max-w-[580px]">
      <AlertSignup
        buttonLabel="Send code"
        cadence={choices.cadence}
        disabled={choices.changes.length === 0}
        targets={[
          {
            targetType: 'matter',
            targetKey: matterKey,
            changes: choices.changes,
          },
        ]}
        preferences={
          <QuestionPreferences value={choices} onChange={setChoices} />
        }
      />
    </div>
  )
}
