import * as stateOutcomes from './coverage/stateOutcomes'
import * as schoolGaps from './coverage/schoolGaps'
import * as councils from './coverage/councilAgenda'
import * as notices from './coverage/notices'
import * as diligent from './coverage/diligent'
import * as river from './coverage/river'
import * as utilities from './coverage/utilityGaps'
import * as north from './coverage/north'
import * as west from './coverage/west'
import * as capital from './coverage/capital'
import * as state from './coverage/state'
import { selectLaunchSources } from './launchScope'
import { SOURCES } from '../sources/registry'
import type { ExtraSource } from './coverage/types'

// A private run can opt into a specific listing without seeding the live
// sources table, triggering the public monitor or claiming local coverage.
// Leave room for the run row and its indexes in one creation transaction.
export const MAX_LISTINGS = 900
export const PILOT = ['orleans-parish', 'lpsc', 'lpsc-u-37882', 'lpsc-u-37425']
export { launchParishes } from '../../src/lib/launch-parishes'
const available: ExtraSource[] = [
  ...SOURCES,
  ...state.sources,
  ...capital.sources,
  ...west.sources,
  ...north.sources,
  ...utilities.sources,
  ...river.sources,
  ...notices.sources,
  ...diligent.sources,
  ...councils.sources,
  ...schoolGaps.sources,
  ...stateOutcomes.sources,
]
export const candidateSources = selectLaunchSources(available)
const enabled = new Map(candidateSources.map((source) => [source.slug, source]))

export function configuration(slug: string): ExtraSource {
  const source = enabled.get(slug)
  if (!source) throw new Error('Unknown pipeline source.')
  return source
}

export function listingInfo(source: ExtraSource) {
  const labels = source.discover
    ? [source.name]
    : source.listings.map((l) => l.label)
  return labels.map((label, index) => ({
    sourceSlug: source.slug,
    label,
    listingKey: source.slug + ':' + index,
    intervalMs:
      (source.slug === 'state-bond-commission-outcomes' ||
      /vote|hearing|notice|deadline|meeting files|agendas?|proposals?|bid open|public comment/i.test(
        label,
      )
        ? 6
        : /minutes only|budget page|audit reports/i.test(label) ||
            source.category === 'audit' ||
            source.category === 'budget'
          ? 24
          : 6) * 3_600_000,
  }))
}
