import { Link } from '@tanstack/react-router'
import { useMutation, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useCallback, useEffect, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import {
  CadencePicker,
  QuestionPreferences,
} from '../../components/cadence-picker'
import type { QuestionChoices } from '../../components/cadence-picker'
import { PageTitle } from '../../components/section'
import { followPlaceLabel } from '../../lib/labels'
import { trackerName } from '../tracker/tracker-name'

type AlertsView = FunctionReturnType<typeof api.email.management.view>
type Follow = NonNullable<AlertsView>['follows'][number]
type Question = Extract<Follow, { targetType: 'matter' }>
type Save = (
  followId: Follow['followId'],
  update?: Follow['cadence'] | QuestionChoices,
) => Promise<boolean>

export function ManageAlertsPage({ token }: { token: string }) {
  // The server checks expiry on its own clock on load and after each change.
  const openView = useMutation(api.email.management.view)
  const setCadence = useMutation(api.email.management.setCadence)
  const setMatterPreferences = useMutation(
    api.email.management.setMatterPreferences,
  )
  const removeFollow = useMutation(api.email.management.removeFollow)
  const [view, setView] = useState<AlertsView | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState<Follow['followId'] | null>(null)

  const reload = useCallback(async () => {
    try {
      setView(await openView({ token }))
      return true
    } catch {
      setError('Could not load your alerts. Reload this page to try again.')
      return false
    }
  }, [openView, token])

  useEffect(() => {
    void reload()
  }, [reload])

  const save: Save = async (followId, update) => {
    if (saving !== null) return false
    setError(null)
    setSaving(followId)
    let saved = false
    try {
      if (!update) await removeFollow({ token, followId })
      else if (typeof update === 'string')
        await setCadence({ token, followId, cadence: update })
      else
        await setMatterPreferences({
          token,
          followId,
          cadence: update.cadence,
          changes: update.changes,
        })
      saved = true
    } catch {
      setError(
        'That did not save. Try again or use the link in your newest email.',
      )
    }
    const loaded = await reload()
    setSaving(null)
    return saved && loaded
  }

  if (view === null) {
    return (
      <>
        <PageTitle>This link has expired</PageTitle>
        <p className="lede mt-4">
          Use the link in your newest Public Parish email.
        </p>
      </>
    )
  }

  return (
    <div className="mx-auto max-w-[580px]">
      <PageTitle>Your email alerts</PageTitle>
      {error ? (
        <p className="mt-4 font-medium text-alert" role="alert">
          {error}
        </p>
      ) : null}
      {view === undefined ? (
        !error && (
          <div
            aria-busy="true"
            aria-label="Loading alerts"
            className="skeleton mt-8 h-28 w-full"
          />
        )
      ) : view.state === 'unsubscribed' ? (
        <p className="reading mt-4">
          You’ve unsubscribed from all Public Parish email.
        </p>
      ) : (
        <>
          <AlertPreferences
            follows={view.follows}
            save={save}
            saving={saving}
          />
          <div className="mt-4 flex flex-wrap justify-between gap-x-5">
            <Link
              className="inline-flex min-h-11 items-center font-semibold no-underline hover:underline"
              to="/following"
            >
              Add places or trackers
            </Link>
            <Link
              className="link-quiet text-alert"
              params={{ token }}
              to="/email/unsubscribe/$token"
            >
              Unsubscribe from all email
            </Link>
          </div>
        </>
      )}
    </div>
  )
}

export function AlertPreferences({
  follows,
  save,
  saving,
}: {
  follows: Follow[]
  save: Save
  saving: Follow['followId'] | null
}) {
  const questions = follows.filter((follow) => follow.targetType === 'matter')
  const live =
    useQuery(
      api.email.matterPublic.alertsEnabled,
      questions.length ? {} : 'skip',
    ) === true
  const others = follows.filter((follow) => follow.targetType !== 'matter')
  const trackers = useQuery(
    api.trackers.featured,
    others.some((follow) => follow.targetType === 'tracker') ? {} : 'skip',
  )

  function nameOf(follow: Follow) {
    // A saved question can outlive the public page it came from.
    if (follow.targetType === 'matter') return follow.question
    if (follow.targetType === 'jurisdiction')
      return followPlaceLabel(follow.targetKey)
    const tracker = trackers?.find((item) => item.slug === follow.targetKey)
    return tracker ? trackerName(tracker) : follow.targetKey
  }

  function row(follow: Follow) {
    const name = nameOf(follow)
    return (
      <li
        className="pt-3 pb-5"
        key={follow.followId}
        aria-busy={saving === follow.followId}
      >
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3">
          <h3 className="min-w-0 flex-[1_1_12rem] text-lg leading-snug font-bold tracking-tight">
            {name}
          </h3>
          <button
            aria-label={`Remove ${name}`}
            className="min-h-11 text-[0.9375rem] font-semibold text-ink-soft hover:text-alert"
            disabled={saving !== null}
            onClick={() => void save(follow.followId)}
            type="button"
          >
            Remove
          </button>
        </div>
        {follow.targetType === 'matter' ? (
          <QuestionEditor follow={follow} save={save} saving={saving} />
        ) : (
          <CadencePicker
            disabled={saving !== null}
            legend={`How often for ${name}`}
            onChange={(cadence) => {
              if (cadence !== follow.cadence)
                void save(follow.followId, cadence)
            }}
            value={follow.cadence}
          />
        )}
      </li>
    )
  }

  if (!follows.length)
    return (
      <p className="lede mt-3">
        You aren’t following any questions, places or trackers.
      </p>
    )

  return (
    <>
      {questions.length > 0 && (
        <section className="mt-8">
          <h2 className="title-section">Questions you follow</h2>
          <p className="mt-2 text-ink-soft">
            {live
              ? 'Choose when we send updates for each question.'
              : 'Question alerts are paused. You can still change your choices.'}
          </p>
          <ul className="mt-4 divide-y divide-line border-y border-line">
            {questions.map(row)}
          </ul>
        </section>
      )}
      {others.length > 0 && (
        <section className="mt-8">
          <h2 className="title-section">Places and trackers</h2>
          <p className="mt-2 text-ink-soft">
            Choose how often to get each alert. Changes save automatically.
          </p>
          <ul className="mt-4 divide-y divide-line border-y border-line">
            {others.map(row)}
          </ul>
        </section>
      )}
    </>
  )
}

function QuestionEditor({
  follow,
  save,
  saving,
}: {
  follow: Question
  save: Save
  saving: Follow['followId'] | null
}) {
  const [draft, setDraft] = useState<QuestionChoices | null>(null)
  const [saved, setSaved] = useState(false)

  function edit(choices: QuestionChoices) {
    const changed =
      choices.cadence !== follow.cadence ||
      choices.changes.length !== follow.changes.length ||
      choices.changes.some((change) => !follow.changes.includes(change))
    setDraft(changed ? choices : null)
    setSaved(false)
  }

  async function submit() {
    if (!draft?.changes.length) return
    if (await save(follow.followId, draft)) {
      setDraft(null)
      setSaved(true)
    }
  }

  return (
    <fieldset className="min-w-0" disabled={saving !== null}>
      <legend className="sr-only">{follow.question}</legend>
      <QuestionPreferences value={draft ?? follow} onChange={edit} />
      <div className="mt-4 flex flex-wrap items-center gap-x-4">
        <button
          className="btn btn-primary"
          disabled={!draft?.changes.length}
          onClick={() => void submit()}
          type="button"
        >
          {saving === follow.followId ? 'Saving…' : 'Save changes'}
        </button>
        {draft && (
          <button
            className="paper-link"
            onClick={() => setDraft(null)}
            type="button"
          >
            Cancel
          </button>
        )}
        <span className="text-sm text-ink-soft" role="status">
          {saved ? 'Changes saved.' : null}
        </span>
      </div>
    </fieldset>
  )
}
