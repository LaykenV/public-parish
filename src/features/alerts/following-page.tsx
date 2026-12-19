import { useQuery } from 'convex/react'
import { useRef, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import type {
  FollowCadence,
  JurisdictionSlug,
} from '../../../convex/validators'
import { AlertSignup } from '../../components/alert-signup'
import { CadencePicker } from '../../components/cadence-picker'
import { Icon } from '../../components/icon'
import { Sheet } from '../../components/sheet'
import { PageTitle } from '../../components/section'
import { TrackerArt } from '../../components/tracker-art'
import { ALL_JURISDICTIONS_KEY, PLACES, PLACE_LABELS } from '../../lib/labels'
import type { FollowTarget, Tracker } from '../../lib/types'
import { placeAlias } from '../home/parishes'
import { trackerName } from '../tracker/tracker-name'

// Email verification saves one pick. The next call can save 12 more.
const MAX_PICKS = 13

type Choice = {
  target: FollowTarget
  label: string
  note?: string
  tracker?: Tracker
}

const keyOf = (target: FollowTarget) =>
  target.targetType + ':' + target.targetKey
const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/saint/g, 'st')
    .replace(/[^a-z0-9]/g, '')

function ChoiceLabel({
  choice,
  showNote = false,
}: {
  choice: Choice
  showNote?: boolean
}) {
  const { tracker, label, note } = choice
  return (
    <>
      {tracker ? (
        <TrackerArt
          category={tracker.category}
          className="w-14 flex-none rounded-lg"
          coverUrl={tracker.coverUrl}
          sizes="56px"
          slug={tracker.slug}
        />
      ) : null}
      <span className="min-w-0 flex-1 text-base leading-snug font-semibold [overflow-wrap:anywhere]">
        {label}
        {showNote && note ? (
          <span className="mt-0.5 block text-sm font-normal text-ink-soft">
            {note}
          </span>
        ) : null}
      </span>
    </>
  )
}

export function FollowingPage({
  place,
  tracker,
}: {
  place: JurisdictionSlug | undefined
  tracker: string | undefined
}) {
  const cutover = useQuery(api.v3.public.getCutoverConfig)
  const isV3 = cutover?.readerMode === 'v3'
  const trackers = useQuery(api.trackers.featured)
  const coveredJurisdictions = useQuery(
    api.v3.public.listCoveredJurisdictions,
    isV3 ? {} : 'skip',
  )
  const overview = useQuery(api.receipts.public.overview, isV3 ? 'skip' : {})
  const v2Live =
    useQuery(
      api.email.matterPublic.alertsEnabled,
      !isV3 && overview?.hasQuestions ? {} : 'skip',
    ) === true
  const live = isV3 ? cutover.alertsMode === 'v3_live' : v2Live
  const [picks, setPicks] = useState<Array<FollowTarget>>(() => {
    const initial: Array<FollowTarget> = []
    if (place) initial.push({ targetType: 'jurisdiction', targetKey: place })
    if (tracker) initial.push({ targetType: 'tracker', targetKey: tracker })
    return initial
  })
  const [cadence, setCadence] = useState<FollowCadence>('both')
  const [editing, setEditing] = useState(false)
  const coveredSet = coveredJurisdictions
    ? new Set(coveredJurisdictions)
    : null
  const places: Array<Choice> = [
    {
      target: { targetType: 'jurisdiction', targetKey: ALL_JURISDICTIONS_KEY },
      label: isV3 ? 'All updates' : 'All receipts',
      note: 'State records and every parish',
    },
    {
      target: { targetType: 'jurisdiction', targetKey: 'louisiana' },
      label: PLACE_LABELS.louisiana,
    },
  ]
  const parishes: Array<Choice> = PLACES.filter(
    (slug) => slug !== 'louisiana',
  ).map((slug) => ({
    label: PLACE_LABELS[slug],
    target: { targetType: 'jurisdiction', targetKey: slug },
    // A capped V2 overview may have missed a parish with records; V3 checks
    // active bodies with a successful check and published matters directly.
    note: isV3
      ? coveredSet && !coveredSet.has(slug)
        ? 'No records yet. Alerts start when we add this parish.'
        : undefined
      : overview &&
          !overview.capped &&
          !overview.places.some((entry) => entry.jurisdictionSlug === slug)
        ? 'No records yet. Alerts start when we add this parish.'
        : undefined,
  }))
  const stories: Array<Choice> = (trackers ?? []).map((item) => ({
    label: trackerName(item),
    target: { targetType: 'tracker', targetKey: item.slug },
    tracker: item,
  }))
  const choices = [...places, ...stories, ...parishes]
  // Only send verified tracker slugs, including when the URL preselects one.
  const selected = picks.flatMap((pick) => {
    const match = choices.find((choice) => keyOf(choice.target) === keyOf(pick))
    return match ? [match] : []
  })
  const waiting = !!tracker && trackers === undefined
  const remove = (target: FollowTarget) =>
    setPicks(picks.filter((pick) => keyOf(pick) !== keyOf(target)))
  function add(target: FollowTarget) {
    if (selected.length >= MAX_PICKS) return
    // "All receipts" covers every place. Switching to a single place
    // replaces that choice without disturbing the selected trackers.
    const keep = picks.filter(
      (pick) =>
        pick.targetType !== 'jurisdiction' ||
        target.targetType !== 'jurisdiction' ||
        (target.targetKey !== ALL_JURISDICTIONS_KEY &&
          pick.targetKey !== ALL_JURISDICTIONS_KEY),
    )
    setPicks([...keep, target])
  }

  return (
    <div className="mx-auto max-w-[580px]">
      <PageTitle>Get alerts</PageTitle>
      <AlertSignup
        buttonLabel="Send code"
        cadence={cadence}
        disabled={waiting || !selected.length || selected.length > MAX_PICKS}
        targets={selected.map((choice) => choice.target)}
        preferences={
          <>
            <p className="lede mt-3">
              Pick what to follow and how often we email you.
            </p>
            <section className="mt-7">
              <h2 className="mb-3 text-lg font-bold tracking-tight">
                What to follow
              </h2>
              {waiting ? (
                <div aria-busy="true" className="skeleton mb-3 h-14" />
              ) : null}
              {selected.length > 0 ? (
                <ul className="mb-3 divide-y divide-line border-y border-line">
                  {selected.map((choice) => (
                    <li
                      className="flex items-center gap-3 py-2"
                      key={keyOf(choice.target)}
                    >
                      <ChoiceLabel choice={choice} showNote />
                      <button
                        aria-label={`Remove ${choice.label}`}
                        className="-mr-2 grid size-11 shrink-0 place-items-center text-ink-soft hover:text-violet"
                        onClick={() => remove(choice.target)}
                        type="button"
                      >
                        <Icon name="close" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              <button
                aria-haspopup="dialog"
                className="field flex items-center gap-3 text-left font-semibold hover:border-violet"
                disabled={waiting}
                onClick={() => setEditing(true)}
                type="button"
              >
                <Icon name="ask" />
                {selected.length
                  ? 'Edit places and trackers'
                  : 'Choose places and trackers'}
              </button>
              {editing ? (
                <AlertPicker
                  groups={[
                    { title: 'Louisiana', entries: places },
                    { title: 'Trackers', entries: stories },
                    { title: 'Parishes', entries: parishes },
                  ]}
                  selected={selected}
                  loading={trackers === undefined}
                  toggle={(target, checked) =>
                    checked ? add(target) : remove(target)
                  }
                  close={() => setEditing(false)}
                />
              ) : null}
            </section>
            <section className="mt-7">
              <h2 className="mb-3 text-lg font-bold tracking-tight">
                How often
              </h2>
              <CadencePicker
                legend="How often"
                value={cadence}
                onChange={setCadence}
              />
            </section>
            <h2 className="mt-7 mb-3 text-lg font-bold tracking-tight">
              Your email
            </h2>
          </>
        }
      />
      {isV3 ? (
        !live ? (
          <section
            className="mt-8 border-t border-line pt-5"
            data-testid="v3-alerts-paused"
          >
            <h2 className="text-lg font-bold tracking-tight">
              Email alerts are paused
            </h2>
            <p className="mt-2 text-ink-soft">
              You can save your places and trackers now. Alerts will start
              automatically once sending resumes.
            </p>
          </section>
        ) : null
      ) : overview?.hasQuestions ? (
        <section className="mt-8 border-t border-line pt-5">
          <h2 className="text-lg font-bold tracking-tight">
            Following a question
          </h2>
          <p className="mt-2 text-ink-soft">
            Look for “Follow this question” on a receipt to choose date changes,
            outcomes or corrections.
            {!live &&
              ' Question alerts are paused. You can save your choices now.'}
          </p>
        </section>
      ) : null}
    </div>
  )
}

function AlertPicker({
  groups,
  selected,
  loading,
  toggle,
  close,
}: {
  groups: Array<{ title: string; entries: Array<Choice> }>
  selected: Array<Choice>
  loading: boolean
  toggle: (target: FollowTarget, checked: boolean) => void
  close: () => void
}) {
  const [search, setSearch] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const atLimit = selected.length >= MAX_PICKS
  const needle = normalize(search)
  const results = groups
    .map((group) => ({
      ...group,
      entries: group.entries.filter(
        (choice) =>
          normalize(choice.label).includes(needle) ||
          normalize(
            choice.tracker?.title ?? placeAlias(choice.target.targetKey),
          ).includes(needle),
      ),
    }))
    .filter((group) => group.entries.length > 0)

  return (
    <Sheet title="Places and trackers" close={close}>
      {(dismiss) => (
        <>
          <label className="mt-2 mb-3 flex shrink-0 items-center gap-3 rounded-xl border border-line bg-canvas px-3 py-3 focus-within:ring-2 focus-within:ring-violet">
            <Icon name="ask" />
            <input
              aria-label="Search places and trackers"
              autoComplete="off"
              className="w-full min-w-0 text-[17px] outline-none"
              onChange={(event) => {
                setSearch(event.target.value)
                if (list.current) list.current.scrollTop = 0
              }}
              placeholder="Search by name"
              type="search"
              value={search}
            />
          </label>
          <div className="sheet-scroll sheet-results" ref={list}>
            {results.map((group) => (
              <fieldset className="mb-4 min-w-0" key={group.title}>
                <legend className="pb-1 text-sm font-semibold text-ink-soft">
                  {group.title}
                </legend>
                {group.entries.map((choice) => {
                  const checked = selected.includes(choice)
                  return (
                    <label
                      className="flex min-h-12 cursor-pointer items-center gap-3 border-t border-line py-2 has-disabled:cursor-default has-disabled:opacity-60"
                      key={keyOf(choice.target)}
                    >
                      <ChoiceLabel
                        choice={choice}
                        showNote={group.title === 'Louisiana'}
                      />
                      <input
                        checked={checked}
                        className="size-5 shrink-0 accent-violet"
                        disabled={atLimit && !checked}
                        onChange={(e) =>
                          toggle(choice.target, e.target.checked)
                        }
                        type="checkbox"
                      />
                    </label>
                  )
                })}
              </fieldset>
            ))}
            {loading ? (
              <p aria-busy="true">Loading trackers…</p>
            ) : !results.length ? (
              <p role="status">No matches. Try fewer letters.</p>
            ) : null}
          </div>
          <div className="sheet-footer">
            <p className="text-sm text-ink-soft" role="status">
              {atLimit
                ? `You’ve picked ${MAX_PICKS}. Remove one to add another.`
                : selected.length + ' selected'}
            </p>
            <button className="btn btn-primary" onClick={dismiss} type="button">
              Done
            </button>
          </div>
        </>
      )}
    </Sheet>
  )
}
