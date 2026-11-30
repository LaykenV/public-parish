import { usePaginatedQuery } from 'convex/react'
import { api } from '../../../convex/_generated/api'
import type { SearchEntry } from '../../../convex/resident/searchContracts'
import type { ExploreSearch, IssueCardData, LifecycleState } from './contracts'
import type { ExploreEntry } from './explore-model'
import { isPastDay, localDay, stateOnDay } from './live-publications'

export function usePublishedSearch(enabled: boolean, search: ExploreSearch) {
  return usePaginatedQuery(api.resident.search.search, enabled ? {
    q: search.q, kind: search.type === 'story' || search.type === 'decision' || search.type === 'issue' || search.type === 'meeting' || search.type === 'body' ? search.type : undefined, place: search.place, body: search.body,
    lifecycle: search.lifecycle, source: search.source, topic: search.topic, date: search.date, sort: search.sort,
  } : 'skip', { initialNumItems: 25 })
}
export function toSearchEntry(row: SearchEntry, today: string = localDay()): ExploreEntry {
  // An issue row's date is its next known action, so a past one can be
  // relabeled. A decision row's date is its meeting and the row does not say
  // whether an agenda or minutes scheduled it, so it keeps its stored state.
  const stored = row.lifecycle as LifecycleState
  const state = row.kind === 'issue' ? stateOnDay(stored, row.date, today) : stored
  const datePassed = isPastDay(row.date, today)
  if (row.kind === 'issue') {
    const issue: IssueCardData = {
      slug: row.key.slice('issue:'.length), href: row.href, title: row.title, whyMatter: row.summary,
      body: row.bodyName, place: row.placeName, placeSlug: row.placeSlug as IssueCardData['placeSlug'], state, topics: row.topics,
      evidence: { status: row.mode === 'full' ? 'Evidence available' : 'Limited information', checked: new Date(row.checkedAt).toISOString() },
      nextDate: row.date && !datePassed ? { date: row.date, label: 'Next known action' } : undefined,
      latestOutcome: row.date && datePassed ? { date: row.date, label: 'Date passed' } : undefined,
    }
    return { kind: 'issue', date: row.date ?? undefined, issue }
  }
  const kind = row.kind === 'story' ? 'Story' : row.kind === 'decision' ? 'Decision record' : row.kind === 'meeting' ? 'Meeting' : 'Government body'
  return { kind, date: row.date ?? undefined, row: {
    kind, href: row.href, title: row.title, summary: row.summary,
    body: row.kind === 'story' ? undefined : row.bodyName, place: row.placeName,
    state: row.kind === 'decision' ? state : undefined,
    date: row.kind === 'story' ? undefined : row.date ?? undefined,
    reviewedThrough: row.kind === 'story' ? row.date ?? undefined : undefined,
    checked: row.kind === 'decision' ? new Date(row.checkedAt).toISOString() : undefined,
    topics: row.topics,
    sourceStatus: row.kind === 'decision' || row.kind === 'story' ? row.mode === 'full' ? 'Evidence available' : 'Limited information' : undefined,
  } }
}
