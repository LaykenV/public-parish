import { describe, expect, it } from 'vitest'

import type { PublishedDecision, PublishedIssue } from './live-publications'
import {
  issueEvidenceNote,
  agendaMeetingDate,
  calendarDay,
  isPastDay,
  localDay,
  stateOnDay,
  toDecisionCard,
  toDecisionRow,
  toIssueCard,
  toIssueLifecycleState,
  toLifecycleState,
} from './live-publications'

const fullDecision: PublishedDecision = {
  bodyName: 'Lafayette City Council',
  lifecycleState: 'postponed',
  meetingAt: null,
  mode: 'full',
  placeName: 'Lafayette Parish',
  placeSlug: 'lafayette-parish',
  recordKey: 'record-key',
  source: {
    officialUrl: 'https://apps.lafayettela.gov/record.pdf',
    retrievedAt: 1_788_000_000_000,
    sourceKind: 'minutes',
  },
  sourceRecordId: 'CO-062-2026',
  summary: 'The council postponed the ordinance.',
  title: 'An ordinance concerning Hellen Street',
}

const fullIssue: PublishedIssue = {
  acceptedAt: 1_788_000_000_000,
  bodyName: 'Rapides Parish Police Jury',
  sourceChecksPaused: false,
  coverageStatus: 'supported',
  decisionCount: 2,
  evidenceCheckedAt: 1_788_000_000_000,
  latestMeetingAt: '2026-06-09T00:00:00.000Z',
  lifecycleState: 'decided',
  mode: 'full',
  nextKnownAction: null,
  placeName: 'Rapides Parish',
  placeSlug: 'rapides-parish',
  revision: 'issue-version-id',
  slug: '2026-millage-levy',
  summary: 'The police jury set the 2026 property-tax millage levy.',
  title: '2026 millage levy on the Rapides Parish tax roll',
  topics: ['Public money'],
  whyItMatters: {
    citationIds: ['citation-1'],
    factor: 'public_money',
    text: 'The levy sets the property-tax rate every parcel owner pays this year.',
  },
}

describe('live publication discovery adapter', () => {
  it('maps accepted fields without inventing an issue or consequence score', () => {
    expect(toDecisionCard(fullDecision)).toMatchObject({
      body: 'Lafayette City Council',
      evidence: { status: 'Evidence available' },
      href: '/decisions/record-key',
      place: 'Lafayette Parish',
      primaryActionLabel: 'View decision',
      showSecondaryActions: false,
      state: 'Postponed',
      topics: [],
      whyMatter: 'The council postponed the ordinance.',
    })
  })

  it('keeps a limited record visibly limited and omits unsupported details', () => {
    const card = toDecisionCard({
      ...fullDecision,
      lifecycleState: null,
      meetingAt: null,
      mode: 'limited',
      summary: null,
    })

    expect(card).toMatchObject({
      evidence: { status: 'Limited information' },
      state: 'Status not stated',
    })
    expect(card?.whyMatter).toBeUndefined()
  })

  it('labels Explore results as decision records with source status', () => {
    expect(toDecisionRow(fullDecision)).toMatchObject({
      href: '/decisions/record-key',
      id: 'CO-062-2026',
      kind: 'Decision record',
      sourceStatus: 'Evidence available',
      state: 'Postponed',
    })
  })

  it('maps every backend lifecycle into resident language', () => {
    expect(toLifecycleState('scheduled')).toBe('Scheduled')
    expect(toLifecycleState('implementing')).toBe('In progress')
    expect(toLifecycleState('decided')).toBe('Decided')
    expect(toLifecycleState(null)).toBe('Status not stated')
  })

  it('maps a published issue without dropping its linked-record context', () => {
    expect(toIssueCard(fullIssue)).toMatchObject({
      body: 'Rapides Parish Police Jury',
      evidence: {
        note: 'Built from 2 linked official decision records.',
        status: 'Evidence available',
      },
      href: '/issues/2026-millage-levy',
      latestOutcome: {
        date: '2026-06-09T00:00:00.000Z',
        label: 'Latest record',
      },
      place: 'Rapides Parish',
      state: 'Decided',
      whyMatter:
        'The levy sets the property-tax rate every parcel owner pays this year.',
    })
  })

  it('falls back to the cited summary when no consequence factor is supported', () => {
    expect(toIssueCard({ ...fullIssue, whyItMatters: null })?.whyMatter).toBe(
      'The police jury set the 2026 property-tax millage levy.',
    )
  })

  it('tells readers when source checks behind an issue are paused or incomplete', () => {
    expect(
      issueEvidenceNote({ decisionCount: 1, coverageStatus: 'paused' }),
    ).toBe(
      'Built from 1 linked official decision record. Source checks for this body are paused.',
    )
    expect(
      issueEvidenceNote({ decisionCount: 3, coverageStatus: 'degraded' }),
    ).toBe(
      'Built from 3 linked official decision records. Some source checks for this body are incomplete.',
    )
    expect(
      issueEvidenceNote({ decisionCount: 3, coverageStatus: 'candidate' }),
    ).toBe('Built from 3 linked official decision records.')
  })

  it('sends the reader’s calendar day, not a UTC day, for ranking', () => {
    expect(localDay(new Date(2026, 8, 12, 23, 30))).toBe('2026-09-12')
    expect(localDay(new Date(2026, 0, 3, 0, 5))).toBe('2026-01-03')
  })

  it('maps issue-specific lifecycle labels into resident language', () => {
    expect(toIssueLifecycleState('active')).toBe('In progress')
    expect(toIssueLifecycleState('complete')).toBe('Completed')
    expect(toIssueLifecycleState('unknown')).toBe('Status not stated')
  })
})

it('reports paused checks even while coverage remains supported', () => {
  expect(issueEvidenceNote({ decisionCount: 2, coverageStatus: 'supported', sourceChecksPaused: true })).toContain('Source checks for this body are paused.')
})

describe('a scheduled record after its date', () => {
  const today = '2026-11-30'

  it('keeps Scheduled through the scheduled day and says Date passed after it', () => {
    expect(stateOnDay('Scheduled', '2026-12-07T17:30:00-06:00', today)).toBe('Scheduled')
    expect(stateOnDay('Scheduled', '2026-11-30T17:30:00-06:00', today)).toBe('Scheduled')
    expect(stateOnDay('Scheduled', '2026-11-30', today)).toBe('Scheduled')
    expect(stateOnDay('Scheduled', '2026-09-14T00:00:00-05:00', today)).toBe('Date passed')
  })

  it('keeps Scheduled when there is no date it can read', () => {
    expect(stateOnDay('Scheduled', null, today)).toBe('Scheduled')
    expect(stateOnDay('Scheduled', undefined, today)).toBe('Scheduled')
    expect(stateOnDay('Scheduled', 'at Noon', today)).toBe('Scheduled')
    expect(isPastDay('at Noon', today)).toBe(false)
  })

  it('reads a date the source printed in full, which is how issue next actions are stored', () => {
    expect(calendarDay('August 26, 2026')).toBe('2026-08-26')
    expect(calendarDay('September 29, 2026, at Noon')).toBe('2026-09-29')
    expect(calendarDay('December 1, 2026')).toBe('2026-12-01')
    expect(isPastDay('August 26, 2026', today)).toBe(true)
    expect(isPastDay('September 29, 2026, at Noon', today)).toBe(true)
    expect(isPastDay('November 30, 2026', today)).toBe(false)
    expect(isPastDay('December 14, 2026', today)).toBe(false)
    // Anything it cannot read for certain keeps today's behavior.
    expect(calendarDay('Sept. 9, 2026')).toBeUndefined()
    expect(calendarDay('Augst 26, 2026')).toBeUndefined()
    expect(calendarDay('August 32, 2026')).toBeUndefined()
    expect(calendarDay('9/9/2026')).toBeUndefined()
    expect(calendarDay('at Noon')).toBeUndefined()
  })

  it('says Date passed on an issue card whose next action was printed as a past date', () => {
    const issue = {
      ...fullIssue,
      lifecycleState: 'scheduled',
      nextKnownAction: { at: 'August 26, 2026', description: 'Council vote' },
    }
    const card = toIssueCard(issue, today)
    expect(card?.nextDate).toBeUndefined()
    expect(card?.latestOutcome).toEqual({ date: 'August 26, 2026', label: 'Date passed' })
    expect(card?.state).toBe('Date passed')
    const upcoming = toIssueCard(
      { ...issue, nextKnownAction: { at: 'December 14, 2026', description: 'Council vote' } },
      today,
    )
    expect(upcoming?.nextDate).toEqual({ date: 'December 14, 2026', label: 'Next known action' })
    expect(upcoming?.state).toBe('Scheduled')
  })

  it('leaves every other state alone when its date has passed', () => {
    expect(stateOnDay('Decided', '2026-09-14', today)).toBe('Decided')
    expect(stateOnDay('Postponed', '2026-09-14', today)).toBe('Postponed')
    expect(stateOnDay('Status not stated', '2026-09-14', today)).toBe('Status not stated')
  })

  it('labels past agenda decision cards and rows without calling them scheduled', () => {
    const past = {
      ...fullDecision,
      lifecycleState: 'scheduled' as const,
      meetingAt: '2026-09-14T17:30:00-05:00',
      source: { ...fullDecision.source, sourceKind: 'agenda' as const },
    }
    const future = { ...past, meetingAt: '2026-12-14T17:30:00-06:00' }
    expect(toDecisionCard(past, today)?.state).toBe('Date passed')
    expect(toDecisionRow(past, today).state).toBe('Date passed')
    expect(toDecisionCard(future, today)?.state).toBe('Scheduled')
    expect(toDecisionRow(future, today).state).toBe('Scheduled')
    expect(toDecisionRow({ ...past, meetingAt: null }, today).state).toBe('Scheduled')
  })

  it('keeps Scheduled on a decision that minutes scheduled, because the hearing can still be ahead', () => {
    const fromMinutes = {
      ...fullDecision,
      lifecycleState: 'scheduled' as const,
      meetingAt: '2026-11-03T17:30:00-06:00',
    }
    expect(fromMinutes.source.sourceKind).toBe('minutes')
    expect(toDecisionCard(fromMinutes, today)?.state).toBe('Scheduled')
    expect(toDecisionRow(fromMinutes, today).state).toBe('Scheduled')
    expect(agendaMeetingDate('minutes', fromMinutes.meetingAt)).toBeUndefined()
    expect(agendaMeetingDate(undefined, fromMinutes.meetingAt)).toBeUndefined()
    expect(agendaMeetingDate('agenda', fromMinutes.meetingAt)).toBe(fromMinutes.meetingAt)
  })

  it('does not call a past date the next known action on an issue card', () => {
    const issue = {
      ...fullIssue,
      lifecycleState: 'scheduled',
      nextKnownAction: { at: '2026-08-26', description: 'Council vote' },
    }
    const card = toIssueCard(issue, today)
    expect(card?.nextDate).toBeUndefined()
    expect(card?.latestOutcome).toEqual({ date: '2026-08-26', label: 'Date passed' })
    expect(card?.state).toBe('Date passed')

    const upcoming = toIssueCard({ ...issue, nextKnownAction: { at: '2026-12-02', description: 'Council vote' } }, today)
    expect(upcoming?.nextDate).toEqual({ date: '2026-12-02', label: 'Next known action' })
    expect(upcoming?.state).toBe('Scheduled')

    const active = toIssueCard({ ...issue, lifecycleState: 'active' }, today)
    expect(active?.nextDate).toBeUndefined()
    expect(active?.state).toBe('In progress')
  })
})
