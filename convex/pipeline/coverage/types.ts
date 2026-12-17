import type { SourceConfig } from '../../sources/registry'
import type { FoundDocument } from '../../sources/adapters'
import type { JurisdictionSlug } from '../../validators'

// These sources only feed a private generation. Promotion to the live list is separate.
export type ExtraSource = SourceConfig & {
  // Only for portals that cannot use a standard adapter. For those use one
  // custom loader per source with an empty listings array.
  discover?: (
    source: SourceConfig,
    now: Date,
    reportProblem: (problem: string) => void,
  ) => Promise<FoundDocument[]>
}

export type BodyCheck = {
  parish: JurisdictionSlug
  body: string
  kind:
    | 'parish'
    | 'municipality'
    | 'school'
    | 'planning'
    | 'utility'
    | 'district'
    | 'port'
    | 'other'
  officialUrl: string
  sourceSlugs: string[]
  // Only name channels for which an official example was actually found.
  channels: Array<
    | 'notice'
    | 'agenda'
    | 'minutes'
    | 'result'
    | 'order'
    | 'budget'
    | 'contract'
    | 'payment'
    | 'attachment'
  >
  checkedOn: string
  gaps: string[]
  sampleUrls?: string[]
  fallback?: string
}
