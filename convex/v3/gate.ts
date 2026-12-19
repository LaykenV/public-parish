import { v } from 'convex/values'
import { citedDollarValues, citedTableUnit, normalizeDollarGroups } from './quoteMoney'
import { locatedRecordText } from './recordText'

import type { Doc, Id } from '../_generated/dataModel'
import { internalMutation } from '../_generated/server'
import {
  NOT_STATED,
  containsMarker,
  parseRecord,
  runsAcrossBreak,
} from '../receipts/locators'
import type { Exact } from '../receipts/money'
import {
  SCREENS_OFF,
  SCREENS_ON,
  amountExact,
  readMoney,
  roundsTo,
  sameValue,
} from '../receipts/money'
import { appearsVerbatim, boundaryMatches, foldForMatch } from '../receipts/quotes'
import { sourceConfig } from '../sources/registry'
import type { JurisdictionSlug } from '../validators'
import {
  canonicalizeJson,
  computeEvidenceHash,
  computePayloadHash,
} from './hash'
import {
  addDaysIso,
  chicagoTodayFromMs,
  computeNextOutcomeCheckAt,
  isValidIsoDay,
} from './time'
import type {
  V3AnchorType,
  V3AnyDocumentId,
  V3CandidatePayload,
  V3CheckedSource,
  V3Citation,
  V3DocKind,
  V3DocProvenance,
  V3EventKind,
  V3MatterState,
  V3SourceBasis,
  V3VisualBlock,
} from './validators'
import {
  MIN_INSTANT_ALERT_PRIORITY_SCORE,
  v3CandidatePayload,
  v3ReviewVerdict,
} from './validators'
import {
  isAllowedDocumentUrl,
  isValidHttpsUrl,
  resolveBodyAllowedHosts,
  resolveBodyAllowedVideoHosts,
} from './watchers'

export { addDaysIso, isValidIsoDay }

export function isOfficialProvenance(
  provenance: V3DocProvenance | undefined,
): boolean {
  return provenance === 'server_verified' || provenance === 'server_verified_ocr'
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MIN_QUOTE_LENGTH = 8
const MAX_CITATIONS = 20
const MAX_VISUAL_BLOCKS = 12

const TRUNCATED_NUMBER_END = /\p{Nd}$/u
const SCALE_OR_PERCENT_AFTER =
  /^[ \t-]*(?:%|(?:thousand|million|billion|trillion|mil|mln|bln|mm|mn|bn|tn|k|m|b)(?![\p{L}\p{N}]))/iu

const HTML_OR_XSS_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'HTML tag', pattern: /<[a-z!/][^>]*>/i },
  { label: 'javascript: URI', pattern: /javascript\s*:/i },
  { label: 'onerror handler', pattern: /\bonerror\s*=/i },
  { label: 'onclick handler', pattern: /\bonclick\s*=/i },
  { label: 'raw markdown bold (**)', pattern: /\*\*/ },
]

const PARTISAN_PATTERN =
  /\b(?:vote\s+yes|vote\s+no|vote\s+against|vote\s+for|corrupt|disastrous|outrageous|must\s+reject|must\s+pass)\b/i

// Reporting a recorded tally is different from telling the reader how
// to vote. Exempt just this phrase, only with a matching minutes quote.
// The rest of the sentence still passes through the neutrality rules.
function neutralityText(text: string, verified: V3Citation[]): string {
  return text.replace(
    /\bminutes recorded a (\d{1,3})[-–](\d{1,3}) (?:committee |board |council )?vote for\b/gi,
    (phrase: string, yes: string, no: string) => {
      const count = yes + '[-–]' + no
      const tally = new RegExp(
        '\\b(?:(?:motion carries|motion passed|vote)\\s+' + count + '|' + count + '\\s+vote)\\b',
        'i',
      )
      return verified.some((c) => c.docKind === 'minutes' && tally.test(c.quote))
        ? 'recorded tally'
        : phrase
    },
  )
}

const OFFICIAL_OUTCOME_EVENT_KINDS = new Set<V3EventKind>([
  'voted',
  'adopted',
  'denied',
  'contract_awarded',
  'payment_recorded',
  'audit_finding',
])

const FUTURE_DISALLOWED_OUTCOME_EVENT_KINDS = new Set<V3EventKind>([
  'voted',
  'adopted',
  'denied',
  'contract_awarded',
  'payment_recorded',
])

const OUTCOME_VERIFIED_ALLOWED_EVENT_KINDS = new Set<V3EventKind>([
  'voted',
  'adopted',
  'denied',
  'contract_awarded',
  'payment_recorded',
  'audit_finding',
  'correction',
])

const VOTE_DOC_KINDS = new Set<V3DocKind>([
  'minutes',
  'ordinance',
  'resolution',
  'order',
  'video_transcript',
])

const OFFICIAL_MINUTES_RECONCILE_DOC_KINDS = new Set<V3DocKind>([
  'minutes',
  'ordinance',
  'resolution',
  'order',
])

const CONTRACT_AWARD_DOC_KINDS = new Set<V3DocKind>([
  'contract',
  'minutes',
  'resolution',
  'order',
])

const MONEY_AWARDED_DOC_KINDS = new Set<V3DocKind>([
  'contract',
  'minutes',
  'resolution',
  'order',
  'audit',
  'payment',
])

const PAYMENT_DOC_KINDS = new Set<V3DocKind>(['payment', 'audit'])

const DEFER_WITHDRAW_DOC_KINDS = new Set<V3DocKind>([
  'minutes',
  'order',
  'resolution',
  'video_transcript',
])

const DEFER_WITHDRAW_QUOTE_PATTERN =
  /\b(?:defer(?:red|ral|ring)?|postpon(?:ed|ing|ement)|tabl(?:ed|ing)|withdrawn?|withdraw(?:ing|al)?|cancel(?:ed|led|ling|lation)?|remov(?:ed|al))\b/i

const DISPOSITION_EVIDENCE_PATTERN =
  /\b(?:pass(?:ed|es|ing)?|approv(?:ed|es|al)?|adopt(?:ed|s|ion)?|carri(?:ed|es)?|aye[s]?|yea[s]?|yes|deni(?:ed|es|al)?|fail(?:ed|s)?|reject(?:ed|s|ion)?|defeat(?:ed|s)?|nay[s]?|no|unanimous(?:ly)?|vot(?:ed|es|ing)|tall(?:y|ied)|ratifi(?:ed|es)?|enact(?:ed|s)?|authoriz(?:ed|es)?|grant(?:ed|s)?|overturn(?:ed|s)?|award(?:ed|s)?)\b|\b\d+\s*[-–—]\s*\d+\b/i

const ALLOWED_PROVIDER_FAMILIES = new Set<string>([
  'anthropic',
  'openai',
  'google',
  'meta',
  'deepseek',
])

const PROVIDER_TOKEN_ALIASES = new Map<string, string>([
  ['anthropic', 'anthropic'],
  ['openrouter:anthropic', 'anthropic'],
  ['claude', 'anthropic'],
  ['claudeagent', 'anthropic'],
  ['claude-agent', 'anthropic'],
  ['claude_agent', 'anthropic'],
  ['claude-code', 'anthropic'],
  ['claude_code', 'anthropic'],
  ['openai', 'openai'],
  ['openrouter:openai', 'openai'],
  ['codex', 'openai'],
  ['codex-cli', 'openai'],
  ['codex_cli', 'openai'],
  ['openai-codex', 'openai'],
  ['google', 'google'],
  ['openrouter:google', 'google'],
  ['gemini', 'google'],
  ['vertex', 'google'],
  ['google-gemini', 'google'],
  ['meta', 'meta'],
  ['openrouter:meta', 'meta'],
  ['meta-llama', 'meta'],
  ['muse', 'meta'],
  ['llama', 'meta'],
  ['deepseek', 'deepseek'],
  ['openrouter:deepseek', 'deepseek'],
])

const NUMBER_WORDS = new Map<string, number>([
  ['zero', 0],
  ['none', 0],
  ['one', 1],
  ['two', 2],
  ['three', 3],
  ['four', 4],
  ['five', 5],
  ['six', 6],
  ['seven', 7],
  ['eight', 8],
  ['nine', 9],
  ['ten', 10],
  ['eleven', 11],
  ['twelve', 12],
  ['thirteen', 13],
  ['fourteen', 14],
  ['fifteen', 15],
  ['sixteen', 16],
  ['seventeen', 17],
  ['eighteen', 18],
  ['nineteen', 19],
  ['twenty', 20],
  ['thirty', 30],
  ['forty', 40],
  ['fifty', 50],
])

const ALLOWED_TRANSITIONS: Record<V3MatterState, ReadonlySet<V3MatterState>> = {
  upcoming: new Set([
    'upcoming',
    'awaiting_record',
    'outcome_verified',
    'deferred',
    'withdrawn',
    'in_committee',
    'record_missing',
  ]),
  awaiting_record: new Set([
    'upcoming',
    'awaiting_record',
    'outcome_verified',
    'deferred',
    'withdrawn',
    'in_committee',
    'record_missing',
  ]),
  in_committee: new Set([
    'upcoming',
    'awaiting_record',
    'outcome_verified',
    'deferred',
    'withdrawn',
    'in_committee',
    'record_missing',
  ]),
  deferred: new Set([
    'upcoming',
    'awaiting_record',
    'outcome_verified',
    'deferred',
    'withdrawn',
    'in_committee',
    'record_missing',
  ]),
  record_missing: new Set([
    'upcoming',
    'awaiting_record',
    'outcome_verified',
    'deferred',
    'withdrawn',
    'record_missing',
  ]),
  outcome_verified: new Set(['outcome_verified', 'deferred', 'withdrawn']),
  withdrawn: new Set(['withdrawn', 'outcome_verified']),
}

export function isValidMatterTransition(
  fromState: V3MatterState | null,
  toState: V3MatterState,
  eventKind?: V3EventKind,
): boolean {
  if (fromState === null) return true
  if (
    eventKind === 'correction' &&
    (fromState === 'outcome_verified' || fromState === 'withdrawn') &&
    toState === 'upcoming'
  ) {
    return true
  }
  return ALLOWED_TRANSITIONS[fromState].has(toState)
}

function inferFamilyFromDeclaredProvider(
  provider: string,
): { family: string } | { proxy: 'openrouter' } | null {
  const token = provider.trim().toLowerCase()
  if (!token) return null
  if (token === 'openrouter') return { proxy: 'openrouter' }
  const mapped = PROVIDER_TOKEN_ALIASES.get(token)
  if (mapped !== undefined && ALLOWED_PROVIDER_FAMILIES.has(mapped)) {
    return { family: mapped }
  }
  return null
}

function inferFamilyFromModelSlug(slug: string): string | null {
  const clean = slug.trim().toLowerCase().replace(/:.*$/, '')
  if (!clean) return null
  if (/^claude(?:[-_.\s/]|$)/.test(clean) || clean.startsWith('claude')) {
    return 'anthropic'
  }
  if (/^(?:gpt|o1|o3|o4|codex)(?:[-_.\s/]|$)/.test(clean)) {
    return 'openai'
  }
  if (/^gemini(?:[-_.\s/]|$)/.test(clean) || clean.startsWith('gemini')) {
    return 'google'
  }
  if (
    /^(?:muse|llama)(?:[-_.\s/]|$)/.test(clean) ||
    clean.startsWith('muse') ||
    clean.startsWith('llama')
  ) {
    return 'meta'
  }
  if (/^deepseek(?:[-_.\s/]|$)/.test(clean) || clean.startsWith('deepseek')) {
    return 'deepseek'
  }
  return null
}

function inferFamilyFromModel(
  model: string,
): { ok: true; family: string } | { ok: false; reason: string } {
  const clean = model.trim().toLowerCase()
  if (!clean) {
    return { ok: false, reason: 'Model ID must be non-empty.' }
  }
  const slashIdx = clean.indexOf('/')
  if (slashIdx !== -1) {
    const prefix = clean.slice(0, slashIdx)
    const slug = clean.slice(slashIdx + 1)
    const slugFamily = inferFamilyFromModelSlug(slug)
    if (slugFamily === null) {
      return {
        ok: false,
        reason: `Unrecognized model ID "${model}" outside allowed provider families.`,
      }
    }
    const prefixMapped = PROVIDER_TOKEN_ALIASES.get(prefix)
    if (prefixMapped === undefined) {
      return {
        ok: false,
        reason: `Unrecognized model vendor prefix "${prefix}" in "${model}".`,
      }
    }
    if (prefixMapped !== slugFamily) {
      return {
        ok: false,
        reason: `Conflicting model vendor prefix "${prefix}" and model "${slug}" in "${model}".`,
      }
    }
    return { ok: true, family: slugFamily }
  }
  const slugFamily = inferFamilyFromModelSlug(clean)
  if (slugFamily === null) {
    return {
      ok: false,
      reason: `Unrecognized model ID "${model}" outside allowed provider families.`,
    }
  }
  return { ok: true, family: slugFamily }
}

export function normalizeModelId(model: string): string {
  const clean = model.trim().toLowerCase()
  const slashIdx = clean.lastIndexOf('/')
  const slug = slashIdx !== -1 ? clean.slice(slashIdx + 1) : clean
  return slug.replace(/:.*$/, '')
}

export function normalizeProviderFamily(
  provider: string,
  model?: string,
): string {
  const declared = inferFamilyFromDeclaredProvider(provider)
  if (declared !== null && 'family' in declared) {
    if (model !== undefined && model.trim().length > 0) {
      const fromModel = inferFamilyFromModel(model)
      if (!fromModel.ok || fromModel.family !== declared.family) {
        return 'unknown'
      }
    }
    return declared.family
  }
  if (declared !== null && 'proxy' in declared && model !== undefined) {
    const fromModel = inferFamilyFromModel(model)
    return fromModel.ok ? fromModel.family : 'unknown'
  }
  return 'unknown'
}

function resolveVerifiedProvider(
  role: 'Writer' | 'Reviewer',
  provider: string,
  model: string,
): { ok: true; family: string } | { ok: false; reason: string } {
  const declared = inferFamilyFromDeclaredProvider(provider)
  if (declared === null) {
    return {
      ok: false,
      reason: `${role} provider "${provider}" must identify a valid provider family (allowed: anthropic, openai, google, meta, deepseek).`,
    }
  }
  const fromModel = inferFamilyFromModel(model)
  if (!fromModel.ok) {
    return { ok: false, reason: `${role}: ${fromModel.reason}` }
  }
  if ('family' in declared && declared.family !== fromModel.family) {
    return {
      ok: false,
      reason: `${role} provider "${provider}" (${declared.family}) conflicts with model "${model}" (${fromModel.family}).`,
    }
  }
  if (!ALLOWED_PROVIDER_FAMILIES.has(fromModel.family)) {
    return {
      ok: false,
      reason: `${role} family "${fromModel.family}" is not allowed.`,
    }
  }
  return { ok: true, family: fromModel.family }
}

function normalizeAnchorValue(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
}

function formatTimestampHms(sec: number): string {
  const total = Math.floor(sec)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  return [hours, minutes, seconds]
    .map((part) => String(part).padStart(2, '0'))
    .join(':')
}

function parseTimestampFromLocator(locator: string): number | null {
  const hms = /^Section\s+(\d{1,2}):(\d{2}):(\d{2})$/i.exec(locator.trim())
  if (hms !== null) {
    const hours = Number(hms[1])
    const minutes = Number(hms[2])
    const seconds = Number(hms[3])
    if (minutes < 60 && seconds < 60) {
      return hours * 3600 + minutes * 60 + seconds
    }
    return null
  }
  const ms = /^Section\s+(\d{1,2}):(\d{2})$/i.exec(locator.trim())
  if (ms !== null) {
    const minutes = Number(ms[1])
    const seconds = Number(ms[2])
    if (seconds < 60) {
      return minutes * 60 + seconds
    }
  }
  return null
}

function quoteNamesParish(
  quote: string,
  targetJurisdiction: JurisdictionSlug,
): boolean {
  if (targetJurisdiction === 'louisiana') return true
  const folded = foldForMatch(quote).toLowerCase()
  const base = targetJurisdiction.replace(/-parish$/, '')

  if (base === 'orleans') {
    return /\b(?:new\s+orleans|orleans)\b/i.test(folded)
  }
  if (base === 'east-baton-rouge') {
    return /\beast\s+baton\s+rouge\b|\b(?<!west\s)baton\s+rouge\b/i.test(folded)
  }
  if (base === 'de-soto') {
    return /\bde\s*soto\b/i.test(folded)
  }
  if (base === 'lasalle') {
    return /\bla\s*salle\b/i.test(folded)
  }

  const parts = base.split('-')
  const regexParts = parts.map((part, idx) => {
    if (idx === 0 && part === 'st') {
      return '(?:st\\.?|saint)'
    }
    return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  })
  const pattern = new RegExp(`\\b${regexParts.join('[\\s.-]+')}\\b`, 'i')
  return pattern.test(folded)
}

function significantDigits(value: Exact): number {
  const size = value.units < 0n ? -value.units : value.units
  if (size === 0n) return 0
  return size.toString().replace(/^0+/, '').length
}

function matchesAnyRecordValue(
  draft: Exact,
  recordValues: ReadonlyArray<Exact>,
): boolean {
  return recordValues.some(
    (recordValue) =>
      sameValue(recordValue, draft) ||
      (significantDigits(draft) >= 2 && roundsTo(recordValue, draft)),
  )
}

function matchQuoteInRecord(
  quote: string,
  recordText: string,
  requestedLocator: string,
):
  | { ok: true; locator: string; segmentText: string }
  | { ok: false; reason: 'truncated_money_or_percent' | 'not_found' } {
  const needle = foldForMatch(quote)
  if (needle.length === 0) return { ok: false, reason: 'not_found' }

  const endsWithDigit = TRUNCATED_NUMBER_END.test(needle)
  const parsed = parseRecord(recordText)
  const withoutMarkersFolded = endsWithDigit
    ? foldForMatch(parsed.withoutMarkers)
    : ''
  let sawTruncated = false

  // A repeated heading can be valid on several pages. Check the supplied
  // page against its own text first, retaining document order for lookahead.
  const order = parsed.segments.map((_, index) => index)
  const preferred = parsed.segments.findIndex((s) => s.locator === requestedLocator)
  if (preferred > 0) order.unshift(...order.splice(preferred, 1))
  for (const segIdx of order) {
    const segment = parsed.segments[segIdx]
    const offsets = boundaryMatches(segment.folded, needle)
    if (offsets.length === 0) continue
    for (const at of offsets) {
      // A page count at the end of a segment followed by agenda heading
      // "B." on the next page is not a billion-dollar abbreviation.
      const end = at + needle.length
      const footer = end === segment.folded.length &&
        /\bpage \d+ of \d+$/i.test(segment.folded)
      if (endsWithDigit && !footer) {
        const after = segment.folded.slice(end)
        const brokenGroup = /^ *, *\d/.test(after) &&
          /\$ *\d[\d, ]*$/.test(segment.folded.slice(0, end))
        if (SCALE_OR_PERCENT_AFTER.test(after) || brokenGroup) {
          sawTruncated = true
          continue
        }
        // Check cross-marker numeric continuation (e.g. "$12" followed by [[Page 2]]\nmillion)
        if (after.trim().length === 0) {
          const nextNonEmpty = parsed.segments
            .slice(segIdx + 1)
            .map((s) => s.folded)
            .find((folded) => folded.length > 0)
          if (
            nextNonEmpty !== undefined &&
            SCALE_OR_PERCENT_AFTER.test(nextNonEmpty)
          ) {
            sawTruncated = true
            continue
          }
        }
      }
      if (endsWithDigit && !footer) {
        const flatOffsets = boundaryMatches(withoutMarkersFolded, needle)
        if (
          flatOffsets.length > 0 &&
          flatOffsets.every((flatAt) =>
            SCALE_OR_PERCENT_AFTER.test(
              withoutMarkersFolded.slice(flatAt + needle.length),
            ),
          )
        ) {
          sawTruncated = true
          continue
        }
      }
      return {
        ok: true,
        locator: segment.locator,
        segmentText: segment.text,
      }
    }
  }

  return {
    ok: false,
    reason: sawTruncated ? 'truncated_money_or_percent' : 'not_found',
  }
}

function extractPlainNumbers(text: string): number[] {
  const folded = foldForMatch(text)
  const numbers: number[] = []
  const pattern =
    /(?<![A-Za-z0-9])([+-]?\d{1,3}(?:,\d{3})+|[+-]?\d+)(?:\.(\d+))?(?![A-Za-z0-9])/g
  for (const match of folded.matchAll(pattern)) {
    const frac = match[2] as string | undefined
    const raw = `${match[1].replaceAll(',', '')}${frac !== undefined ? `.${frac}` : ''}`
    const parsed = Number(raw)
    if (Number.isFinite(parsed)) {
      numbers.push(parsed)
    }
  }
  return numbers
}

function numberMatchesAny(target: number, candidates: ReadonlyArray<number>): boolean {
  const tol = Math.max(1e-6, Math.abs(target) * 1e-6)
  return candidates.some((value) => Math.abs(value - target) <= tol)
}

function extractVoteIntegers(quote: string): {
  numbers: Set<number>
  unanimous: boolean
} {
  // Strip currency figures, ISO dates, and alphanumeric code tokens like PO-042-2026
  const stripped = foldForMatch(quote)
    .replace(/\$\s*\d[\d,]*(?:\.\d+)?(?:\s*(?:thousand|million|billion|trillion|mil|mln|bln|mm|mn|bn|tn|k|m|b))?/gi, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\b[A-Za-z]{1,8}-\d[\d-]*\b/g, ' ')

  const numbers = new Set<number>()
  for (const match of stripped.matchAll(
    /(?<![A-Za-z0-9]|\d\.)(\d+)(?![A-Za-z0-9]|\.\d)/g,
  )) {
    const n = Number(match[1])
    if (Number.isInteger(n) && n >= 0 && n <= 500) {
      numbers.add(n)
    }
  }
  for (const match of stripped.matchAll(/\b([a-z]+)\b/gi)) {
    const word = match[1].toLowerCase()
    const mapped = NUMBER_WORDS.get(word)
    if (mapped !== undefined) {
      numbers.add(mapped)
    }
  }

  return {
    numbers,
    unanimous: /\bunanimous(?:ly)?\b/i.test(stripped),
  }
}

function collectVisualBlockTexts(
  blocks: ReadonlyArray<V3VisualBlock>,
): Array<{ field: string; text: string }> {
  const texts: Array<{ field: string; text: string }> = []
  blocks.forEach((block, index) => {
    const prefix = `visualBlocks[${index}] (${block.kind})`
    switch (block.kind) {
      case 'money_breakdown':
        texts.push({ field: `${prefix}.title`, text: block.title })
        if (block.note !== undefined) {
          texts.push({ field: `${prefix}.note`, text: block.note })
        }
        block.items.forEach((item, itemIdx) => {
          texts.push({
            field: `${prefix}.items[${itemIdx}].label`,
            text: item.label,
          })
          texts.push({
            field: `${prefix}.items[${itemIdx}].amountDisplay`,
            text: item.amountDisplay,
          })
        })
        break
      case 'before_after':
        texts.push({ field: `${prefix}.title`, text: block.title })
        texts.push({ field: `${prefix}.metricLabel`, text: block.metricLabel })
        texts.push({
          field: `${prefix}.beforeDisplay`,
          text: block.beforeDisplay,
        })
        texts.push({
          field: `${prefix}.afterDisplay`,
          text: block.afterDisplay,
        })
        if (block.deltaDisplay !== undefined) {
          texts.push({
            field: `${prefix}.deltaDisplay`,
            text: block.deltaDisplay,
          })
        }
        if (block.unit !== undefined) {
          texts.push({ field: `${prefix}.unit`, text: block.unit })
        }
        break
      case 'vote_breakdown':
        texts.push({ field: `${prefix}.summary`, text: block.summary })
        block.rollCall?.forEach((entry, entryIdx) => {
          texts.push({
            field: `${prefix}.rollCall[${entryIdx}].member`,
            text: entry.member,
          })
        })
        break
      case 'decision_timeline':
        block.steps.forEach((step, stepIdx) => {
          texts.push({
            field: `${prefix}.steps[${stepIdx}].label`,
            text: step.label,
          })
          if (step.date !== undefined) {
            texts.push({
              field: `${prefix}.steps[${stepIdx}].date`,
              text: step.date,
            })
          }
        })
        break
      case 'action_window':
        texts.push({ field: `${prefix}.actionLabel`, text: block.actionLabel })
        texts.push({
          field: `${prefix}.howToParticipate`,
          text: block.howToParticipate,
        })
        if (block.timeDisplay !== undefined) {
          texts.push({
            field: `${prefix}.timeDisplay`,
            text: block.timeDisplay,
          })
        }
        if (block.location !== undefined) {
          texts.push({ field: `${prefix}.location`, text: block.location })
        }
        break
      case 'impact_map':
        texts.push({ field: `${prefix}.title`, text: block.title })
        block.areas.forEach((area, areaIdx) => {
          texts.push({
            field: `${prefix}.areas[${areaIdx}].label`,
            text: area.label,
          })
          if (area.detail !== undefined) {
            texts.push({
              field: `${prefix}.areas[${areaIdx}].detail`,
              text: area.detail,
            })
          }
        })
        break
      case 'missing_record':
        texts.push({
          field: `${prefix}.expectedRecord`,
          text: block.expectedRecord,
        })
        block.checkedSources.forEach((src, srcIdx) => {
          texts.push({
            field: `${prefix}.checkedSources[${srcIdx}].name`,
            text: src.name,
          })
        })
        break
    }
  })
  return texts
}

export type GateDocumentMeta = {
  bodySlug: string
  jurisdictionSlug: string
  docKind: V3DocKind
  provenance: V3DocProvenance
  url: string
}

export type GateSourceDoc = {
  _id: V3AnyDocumentId
  contentHash: string
  extractedText: string
  reparsedText?: string
  url: string
  meta: GateDocumentMeta | null
}

export type GateExistingMatter = {
  matterKey: string
  slug: string
  bodySlug: string
  state: V3MatterState
  sourceBasis: V3SourceBasis
  anchorType: V3AnchorType
  anchorValue?: string
  scheduledDay?: string
  latestEventDay: string
}

export type GateAttestation = {
  verdict: 'approved' | 'rejected'
  reviewerProvider: string
  reviewerModel: string
  matterLinkConfirmed: boolean
}

export type EvaluateCandidateInput = {
  candidate: V3CandidatePayload
  docsById: ReadonlyMap<string, GateSourceDoc>
  existingMatter: GateExistingMatter | null
  attestation: GateAttestation | null
  today: string
  allowedHosts?: ReadonlyArray<string>
  allowedVideoHosts?: ReadonlyArray<string>
  duplicatePayloadExists?: boolean
  slugConflictMatterKey?: string | null
  legacyRedirectConflicts?: ReadonlyArray<{
    legacySlug: string
    ownerMatterKey: string
  }>
}

export type EvaluateCandidateResult = {
  ok: boolean
  reasons: string[]
  verifiedCitations: V3Citation[]
}

export function evaluateCandidate(
  input: EvaluateCandidateInput,
): EvaluateCandidateResult {
  const { candidate, docsById, existingMatter, attestation, today } = input
  const reasons: string[] = []

  // Basic structural validation & array caps
  if (candidate.matterKey.trim().length === 0) {
    reasons.push('matterKey must be non-empty.')
  }
  if (!SLUG_PATTERN.test(candidate.slug)) {
    reasons.push(`slug "${candidate.slug}" must be lowercase kebab-case.`)
  }
  if (candidate.bodySlug.trim().length === 0) {
    reasons.push('bodySlug must be non-empty.')
  }
  if (candidate.title.trim().length === 0) {
    reasons.push('title must be non-empty.')
  }
  if (candidate.plainSummary.trim().length === 0) {
    reasons.push('plainSummary must be non-empty.')
  }
  if (candidate.citations.length > MAX_CITATIONS) {
    reasons.push(
      `citations count (${candidate.citations.length}) exceeds maximum of ${MAX_CITATIONS}.`,
    )
  }
  if (candidate.visualBlocks.length > MAX_VISUAL_BLOCKS) {
    reasons.push(
      `visualBlocks count (${candidate.visualBlocks.length}) exceeds maximum of ${MAX_VISUAL_BLOCKS}.`,
    )
  }
  if (
    !Number.isFinite(candidate.priorityScore) ||
    candidate.priorityScore < 1 ||
    candidate.priorityScore > 100
  ) {
    reasons.push('priorityScore must be a finite number between 1 and 100.')
  }
  if (!isValidIsoDay(candidate.eventDay)) {
    reasons.push(`eventDay "${candidate.eventDay}" must be a valid YYYY-MM-DD date.`)
  }
  if (
    candidate.scheduledDay !== undefined &&
    !isValidIsoDay(candidate.scheduledDay)
  ) {
    reasons.push(
      `scheduledDay "${candidate.scheduledDay}" must be a valid YYYY-MM-DD date.`,
    )
  }

  // Replay protection, slug ownership, and legacy redirect conflict checks
  if (input.duplicatePayloadExists === true) {
    reasons.push(
      'Duplicate payloadHash replay: this exact candidate event has already been published.',
    )
  }
  if (
    input.slugConflictMatterKey !== undefined &&
    input.slugConflictMatterKey !== null &&
    input.slugConflictMatterKey !== candidate.matterKey
  ) {
    reasons.push(
      `Slug "${candidate.slug}" is already owned by matter "${input.slugConflictMatterKey}".`,
    )
  }
  for (const conflict of input.legacyRedirectConflicts ?? []) {
    reasons.push(
      `Legacy redirect slug "${conflict.legacySlug}" is already owned by matter "${conflict.ownerMatterKey}".`,
    )
  }

  // Validate ALL checkedSources URLs (candidate-level and missing_record blocks)
  const validateCheckedSources = (
    label: string,
    sources: ReadonlyArray<V3CheckedSource>,
  ) => {
    sources.forEach((src, idx) => {
      if (src.url !== undefined && !isValidHttpsUrl(src.url)) {
        reasons.push(
          `${label}[${idx}].url "${src.url}" must be a valid https:// URL.`,
        )
      }
    })
  }
  if (candidate.checkedSources !== undefined) {
    validateCheckedSources('checkedSources', candidate.checkedSources)
  }
  candidate.visualBlocks.forEach((block, blockIdx) => {
    if (block.kind === 'missing_record') {
      validateCheckedSources(
        `visualBlocks[${blockIdx}].checkedSources`,
        block.checkedSources,
      )
    }
  })

  // 1. Evidence, Provenance & Quote Integrity
  const isPureMissingRecord =
    candidate.proposedState === 'record_missing' &&
    candidate.eventKind === 'missing_record' &&
    candidate.visualBlocks.length > 0 &&
    candidate.visualBlocks.every((block) => block.kind === 'missing_record')

  if (!isPureMissingRecord && candidate.citations.length === 0) {
    reasons.push(
      'At least one verified citation is required unless publishing a pure record_missing + missing_record entry.',
    )
  }

  const verifiedCitations: V3Citation[] = []
  const verifiedById = new Map<string, V3Citation>()
  const citationProvenanceById = new Map<string, V3DocProvenance>()
  const quoteMoneyByCitationId = new Map<string, Exact[]>()
  const allVerifiedQuoteMoney: Exact[] = []
  const verifiedSegments = new Map<string, string>()

  const isOfficialOutcomeCandidate =
    candidate.sourceBasis === 'official_record' &&
    (candidate.proposedState === 'outcome_verified' ||
      OFFICIAL_OUTCOME_EVENT_KINDS.has(candidate.eventKind))

  for (const citation of candidate.citations) {
    if (verifiedById.has(citation.id)) {
      reasons.push(`Duplicate citation id "${citation.id}".`)
      continue
    }
    const doc = docsById.get(citation.sourceDocumentId)
    if (doc === undefined) {
      reasons.push(
        `Citation "${citation.id}" references missing sourceDocument "${citation.sourceDocumentId}".`,
      )
      continue
    }
    if (doc.contentHash !== citation.contentHash) {
      reasons.push(
        `Citation "${citation.id}" contentHash does not match archived sourceDocument.`,
      )
      continue
    }
    if (doc.meta === null) {
      reasons.push(
        `Citation "${citation.id}" is missing archived v3DocumentMeta provenance.`,
      )
      continue
    }
    if (doc.meta.docKind !== citation.docKind) {
      reasons.push(
        `Document provenance: citation "${citation.id}" docKind "${citation.docKind}" does not match archived docKind "${doc.meta.docKind}".`,
      )
      continue
    }
    if (doc.meta.bodySlug !== candidate.bodySlug) {
      reasons.push(
        `Document provenance: citation "${citation.id}" belongs to body "${doc.meta.bodySlug}", not "${candidate.bodySlug}".`,
      )
      continue
    }
    if (doc.meta.jurisdictionSlug !== candidate.jurisdictionSlug) {
      if (
        doc.meta.jurisdictionSlug === 'louisiana' &&
        candidate.jurisdictionSlug !== 'louisiana'
      ) {
        if (!quoteNamesParish(citation.quote, candidate.jurisdictionSlug)) {
          reasons.push(
            `Jurisdiction mismatch: statewide citation "${citation.id}" does not explicitly name target parish "${candidate.jurisdictionSlug}".`,
          )
          continue
        }
      } else {
        reasons.push(
          `Jurisdiction mismatch: citation "${citation.id}" belongs to "${doc.meta.jurisdictionSlug}", not "${candidate.jurisdictionSlug}".`,
        )
        continue
      }
    }

    if (!isOfficialProvenance(doc.meta.provenance)) {
      const hasBodyHostPolicy =
        input.allowedHosts !== undefined || input.allowedVideoHosts !== undefined
      const videoHostAllowed =
        !hasBodyHostPolicy ||
        isAllowedDocumentUrl(
          doc.url,
          input.allowedHosts ?? [],
          'video_transcript',
          input.allowedVideoHosts ?? [],
        )
      const allowedVideoTranscript =
        doc.meta.docKind === 'video_transcript' &&
        candidate.sourceBasis === 'meeting_video' &&
        videoHostAllowed
      const allowedNonOutcomeNotice =
        !isOfficialOutcomeCandidate &&
        candidate.proposedState !== 'outcome_verified' &&
        candidate.proposedState !== 'deferred' &&
        candidate.proposedState !== 'withdrawn' &&
        !OFFICIAL_OUTCOME_EVENT_KINDS.has(candidate.eventKind) &&
        candidate.eventKind !== 'deferred' &&
        candidate.eventKind !== 'withdrawn'
      if (!allowedVideoTranscript && !allowedNonOutcomeNotice) {
        reasons.push(
          `Document provenance: worker_supplied citation "${citation.id}" cannot back "${candidate.eventKind}" / state "${candidate.proposedState}" (requires server_verified record or per-body-allowlisted meeting_video transcript).`,
        )
        continue
      }
    }

    if (citation.quote.trim().length < MIN_QUOTE_LENGTH) {
      reasons.push(
        `Citation "${citation.id}" quote must be at least ${MIN_QUOTE_LENGTH} characters.`,
      )
      continue
    }
    if (containsMarker(citation.quote)) {
      reasons.push(
        `Citation "${citation.id}" quote contains a forbidden page/section marker.`,
      )
      continue
    }

    const rawText = doc.reparsedText ?? doc.extractedText
    const recordText = isOfficialProvenance(doc.meta.provenance) ? locatedRecordText(rawText) : rawText
    if (runsAcrossBreak(citation.quote, recordText)) {
      reasons.push(
        `Citation "${citation.id}" quote crosses a page or section break.`,
      )
      continue
    }

    const match = matchQuoteInRecord(citation.quote, recordText, citation.locator.trim())
    if (!match.ok) {
      if (match.reason === 'truncated_money_or_percent') {
        reasons.push(
          `Citation "${citation.id}" quote is truncated right before a monetary scale word or percent sign.`,
        )
      } else {
        const fallbackRaw = appearsVerbatim(citation.quote, recordText)
        reasons.push(
          fallbackRaw
            ? `Citation "${citation.id}" quote does not stay within a single record segment.`
            : `Citation "${citation.id}" quote was not found verbatim on word/number boundaries in archived document.`,
        )
      }
      continue
    }

    let derivedLocator = match.locator
    let derivedTimestampSec = citation.timestampSec
    if (derivedLocator === NOT_STATED) {
      if (
        citation.docKind === 'video_transcript' &&
        typeof citation.timestampSec === 'number' &&
        Number.isFinite(citation.timestampSec) &&
        citation.timestampSec >= 0
      ) {
        derivedLocator = `Timestamp ${formatTimestampHms(citation.timestampSec)}`
      } else {
        reasons.push(
          `Citation "${citation.id}" lacks a precise locator (record segment has no page, section, or valid video timestamp).`,
        )
        continue
      }
    } else if (citation.docKind === 'video_transcript') {
      const markerTimestampSec = parseTimestampFromLocator(derivedLocator)
      if (markerTimestampSec !== null) {
        if (citation.timestampSec !== undefined) {
          if (
            !Number.isFinite(citation.timestampSec) ||
            citation.timestampSec < 0 ||
            Math.abs(citation.timestampSec - markerTimestampSec) > 2
          ) {
            reasons.push(
              `Citation "${citation.id}" timestampSec (${citation.timestampSec}) disagrees with matched video segment locator "${derivedLocator}" (${markerTimestampSec}s).`,
            )
            continue
          }
        } else {
          derivedTimestampSec = markerTimestampSec
        }
      }
    }

    const suppliedLocator = citation.locator.trim()
    if (
      suppliedLocator.length > 0 &&
      suppliedLocator.toLowerCase() !== NOT_STATED.toLowerCase() &&
      foldForMatch(suppliedLocator).toLowerCase() !==
        foldForMatch(derivedLocator).toLowerCase()
    ) {
      reasons.push(
        `Citation "${citation.id}" locator "${suppliedLocator}" does not match record locator "${derivedLocator}".`,
      )
      continue
    }

    const verified: V3Citation = {
      ...citation,
      locator: derivedLocator,
      url: doc.url,
      ...(derivedTimestampSec === undefined
        ? {}
        : { timestampSec: derivedTimestampSec }),
    }
    verifiedCitations.push(verified)
    verifiedById.set(verified.id, verified)
    citationProvenanceById.set(verified.id, doc.meta.provenance)

    if (isOfficialProvenance(doc.meta.provenance)) {
      verifiedSegments.set(verified.id, match.segmentText)
    }
  }

  // Only pair units after checking all quotes, independent of citation order.
  const tableUnits = new Map<string, string | undefined>()
  for (const citation of verifiedCitations) {
    const segment = verifiedSegments.get(citation.id)
    if (segment === undefined) continue
    const quotes = verifiedCitations.filter(other =>
      other.sourceDocumentId === citation.sourceDocumentId &&
      other.locator === citation.locator &&
      verifiedSegments.get(other.id) === segment
    ).map(other => other.quote)
    const unit = citedTableUnit(segment, quotes)
    tableUnits.set(citation.id, unit)
    const values = citedDollarValues(citation.quote, false, unit)
    quoteMoneyByCitationId.set(citation.id, values)
    allVerifiedQuoteMoney.push(...values)
  }

  // 2. Money & Figure Integrity + Visual Block Citation Resolution
  const checkProseMoney = (
    label: string,
    text: string,
    allowedValues: ReadonlyArray<Exact>,
  ) => {
    const normalized = normalizeDollarGroups(text)
    const readingOff = readMoney(normalized, SCREENS_OFF)
    const readingOn = readMoney(normalized, SCREENS_ON)
    if (readingOff.unreadable.length > 0 || readingOn.unreadable.length > 0) {
      const sample =
        readingOff.unreadable.at(0) ?? readingOn.unreadable.at(0) ?? ''
      reasons.push(`Unreadable dollar figure "${sample}" in ${label}.`)
      return
    }
    for (const fig of readingOff.figures) {
      if (!matchesAnyRecordValue(fig.value, allowedValues)) {
        reasons.push(
          `Dollar figure "${fig.text}" in ${label} does not match any verified server_verified citation.`,
        )
      }
    }
  }

  checkProseMoney('title', candidate.title, allVerifiedQuoteMoney)
  checkProseMoney('plainSummary', candidate.plainSummary, allVerifiedQuoteMoney)
  checkProseMoney(
    'priorityRationale',
    candidate.priorityRationale,
    allVerifiedQuoteMoney,
  )
  if (candidate.missingRecordReason !== undefined) {
    checkProseMoney(
      'missingRecordReason',
      candidate.missingRecordReason,
      allVerifiedQuoteMoney,
    )
  }

  candidate.visualBlocks.forEach((block, blockIdx) => {
    const prefix = `visualBlocks[${blockIdx}] (${block.kind})`
    switch (block.kind) {
      case 'money_breakdown': {
        checkProseMoney(`${prefix}.title`, block.title, allVerifiedQuoteMoney)
        if (block.note !== undefined) {
          checkProseMoney(`${prefix}.note`, block.note, allVerifiedQuoteMoney)
        }
        block.items.forEach((item, itemIdx) => {
          const itemPrefix = `visualBlocks[${blockIdx}].items[${itemIdx}]`
          const citation = verifiedById.get(item.citationId)
          if (citation === undefined) {
            reasons.push(
              `${itemPrefix} references unverified citation "${item.citationId}".`,
            )
            return
          }
          if (!isOfficialProvenance(citationProvenanceById.get(citation.id))) {
            reasons.push(
              `Document provenance: ${itemPrefix} cannot use worker_supplied citation "${citation.id}" for money_breakdown.`,
            )
            return
          }
          const signedChange = item.amountUsd < 0 &&
            /\b(?:decrease|decreased|reduction|reduced|cut)\b/i.test(item.label) &&
            !/\b(?:increase|gain|rise|raised|not|no)\b/i.test(item.label)
          const quoteValues = signedChange && isOfficialProvenance(citationProvenanceById.get(citation.id))
            ? citedDollarValues(citation.quote, true, tableUnits.get(citation.id))
            : quoteMoneyByCitationId.get(citation.id) ?? []
          checkProseMoney(`${itemPrefix}.label`, item.label, allVerifiedQuoteMoney)

          const parsed = amountExact(item.amountUsd)
          if ('error' in parsed) {
            reasons.push(
              `${itemPrefix} amountUsd is invalid (${parsed.error}).`,
            )
            return
          }
          const exactOk = quoteValues.some(
            (recordVal) =>
              sameValue(recordVal, parsed.value) ||
              (significantDigits(parsed.value) >= 2 &&
                roundsTo(recordVal, parsed.value)),
          )
          if (!exactOk) {
            reasons.push(
              `${itemPrefix} amountUsd (${item.amountUsd}) does not match any dollar figure in citation "${citation.id}".`,
            )
          }

          const displayReading = readMoney(normalizeDollarGroups(item.amountDisplay), SCREENS_OFF)
          const displayReadingOn = readMoney(normalizeDollarGroups(item.amountDisplay), SCREENS_ON)
          if (
            displayReading.unreadable.length > 0 ||
            displayReadingOn.unreadable.length > 0 ||
            displayReading.figures.length === 0
          ) {
            reasons.push(
              `${itemPrefix}.amountDisplay "${item.amountDisplay}" must contain a readable dollar figure matching amountUsd.`,
            )
          } else {
            for (const fig of displayReading.figures) {
              if (!matchesAnyRecordValue(fig.value, quoteValues)) {
                reasons.push(
                  `Dollar figure "${fig.text}" in ${itemPrefix}.amountDisplay does not match citation "${citation.id}".`,
                )
              }
            }
            const matchesAmountUsd = displayReading.figures.some(
              (fig) =>
                sameValue(parsed.value, fig.value) ||
                (significantDigits(fig.value) >= 2 &&
                  roundsTo(parsed.value, fig.value)) ||
                (significantDigits(parsed.value) >= 2 &&
                  roundsTo(fig.value, parsed.value)),
            )
            if (!matchesAmountUsd) {
              reasons.push(
                `${itemPrefix}.amountDisplay "${item.amountDisplay}" does not match amountUsd (${item.amountUsd}).`,
              )
            }
          }

          if (item.phase === 'paid' && !PAYMENT_DOC_KINDS.has(citation.docKind)) {
            reasons.push(
              `${itemPrefix} phase "paid" requires a payment or audit citation.`,
            )
          }
          if (
            item.phase === 'awarded' &&
            !MONEY_AWARDED_DOC_KINDS.has(citation.docKind)
          ) {
            reasons.push(
              `${itemPrefix} phase "awarded" requires a contract, minutes, resolution, order, audit, or payment citation.`,
            )
          }
        })
        break
      }
      case 'before_after': {
        checkProseMoney(`${prefix}.title`, block.title, allVerifiedQuoteMoney)
        checkProseMoney(
          `${prefix}.metricLabel`,
          block.metricLabel,
          allVerifiedQuoteMoney,
        )
        const citation = verifiedById.get(block.citationId)
        if (citation === undefined) {
          reasons.push(
            `${prefix} references unverified citation "${block.citationId}".`,
          )
          break
        }
        const beforeMoney = readMoney(block.beforeDisplay, SCREENS_OFF)
        const afterMoney = readMoney(block.afterDisplay, SCREENS_OFF)
        const deltaMoney =
          block.deltaDisplay !== undefined
            ? readMoney(block.deltaDisplay, SCREENS_OFF)
            : null
        const isMoneyBlock =
          beforeMoney.figures.length > 0 ||
          afterMoney.figures.length > 0 ||
          (deltaMoney !== null && deltaMoney.figures.length > 0) ||
          /\b(?:usd|dollar|\$)\b/i.test(block.unit ?? '')

        if (
          isMoneyBlock &&
          !isOfficialProvenance(citationProvenanceById.get(citation.id))
        ) {
          reasons.push(
            `Document provenance: ${prefix} cannot use worker_supplied citation "${citation.id}" for money claims.`,
          )
          break
        }

        const quoteValues = quoteMoneyByCitationId.get(citation.id) ?? []
        const quotePlainNumbers = extractPlainNumbers(citation.quote)
        checkProseMoney(
          `visualBlocks[${blockIdx}].beforeDisplay`,
          block.beforeDisplay,
          quoteValues,
        )
        checkProseMoney(
          `visualBlocks[${blockIdx}].afterDisplay`,
          block.afterDisplay,
          quoteValues,
        )

        const verifyNumericEndpoint = (
          fieldLabel: 'beforeValue' | 'afterValue',
          value: number | undefined,
          display: string,
          displayMoney: ReturnType<typeof readMoney>,
        ) => {
          if (value === undefined) return
          if (!Number.isFinite(value)) {
            reasons.push(`${prefix}.${fieldLabel} must be a finite number.`)
            return
          }
          if (displayMoney.figures.length > 0) {
            const parsedVal = amountExact(value)
            if ('error' in parsedVal) {
              reasons.push(
                `${prefix}.${fieldLabel} (${value}) is invalid (${parsedVal.error}).`,
              )
              return
            }
            const agreesDisplay = displayMoney.figures.some(
              (fig) =>
                sameValue(parsedVal.value, fig.value) ||
                (significantDigits(fig.value) >= 2 &&
                  roundsTo(parsedVal.value, fig.value)) ||
                (significantDigits(parsedVal.value) >= 2 &&
                  roundsTo(fig.value, parsedVal.value)),
            )
            if (!agreesDisplay) {
              reasons.push(
                `${prefix}.${fieldLabel} (${value}) does not agree with display "${display}".`,
              )
            }
            if (!matchesAnyRecordValue(parsedVal.value, quoteValues)) {
              reasons.push(
                `${prefix}.${fieldLabel} (${value}) does not match any dollar figure in citation "${citation.id}".`,
              )
            }
          } else {
            const displayNums = extractPlainNumbers(display)
            if (!numberMatchesAny(value, displayNums)) {
              reasons.push(
                `${prefix}.${fieldLabel} (${value}) does not agree with display "${display}".`,
              )
            }
            if (!numberMatchesAny(value, quotePlainNumbers)) {
              reasons.push(
                `${prefix}.${fieldLabel} (${value}) does not appear in citation "${citation.id}".`,
              )
            }
          }
        }

        verifyNumericEndpoint(
          'beforeValue',
          block.beforeValue,
          block.beforeDisplay,
          beforeMoney,
        )
        verifyNumericEndpoint(
          'afterValue',
          block.afterValue,
          block.afterDisplay,
          afterMoney,
        )

        if (block.deltaDisplay !== undefined) {
          const deltaOn = readMoney(block.deltaDisplay, SCREENS_ON)
          if (
            (deltaMoney !== null && deltaMoney.unreadable.length > 0) ||
            deltaOn.unreadable.length > 0
          ) {
            const sample =
              deltaMoney?.unreadable.at(0) ?? deltaOn.unreadable.at(0) ?? ''
            reasons.push(
              `Unreadable dollar figure "${sample}" in ${prefix}.deltaDisplay.`,
            )
          } else if (deltaMoney !== null && deltaMoney.figures.length > 0) {
            if (
              block.beforeValue !== undefined &&
              block.afterValue !== undefined &&
              Number.isFinite(block.beforeValue) &&
              Number.isFinite(block.afterValue)
            ) {
              const expectedDelta =
                Math.round((block.afterValue - block.beforeValue) * 100) / 100
              const expectedAbsExact = amountExact(Math.abs(expectedDelta))
              const hasExplicitPlus = /\+\s*(?:US\s*)?\$/.test(
                block.deltaDisplay,
              )
              for (const fig of deltaMoney.figures) {
                const figNegative = fig.value.units < 0n
                const wrongSign =
                  (expectedDelta > 0 && figNegative) ||
                  (expectedDelta < 0 && hasExplicitPlus && !figNegative)
                const figAbs: Exact = {
                  units: figNegative ? -fig.value.units : fig.value.units,
                  exp: fig.value.exp,
                }
                const matchesComputed =
                  !wrongSign &&
                  !('error' in expectedAbsExact) &&
                  (sameValue(expectedAbsExact.value, figAbs) ||
                    (significantDigits(figAbs) >= 2 &&
                      roundsTo(expectedAbsExact.value, figAbs)))
                const matchesQuote = matchesAnyRecordValue(
                  fig.value,
                  quoteValues,
                )
                if (!matchesComputed && !matchesQuote) {
                  reasons.push(
                    `${prefix}.deltaDisplay "${block.deltaDisplay}" is inconsistent with beforeValue (${block.beforeValue}) and afterValue (${block.afterValue}).`,
                  )
                }
              }
            } else {
              checkProseMoney(
                `${prefix}.deltaDisplay`,
                block.deltaDisplay,
                quoteValues,
              )
            }
          }

          // Check percentage figures in deltaDisplay when beforeValue/afterValue are provided
          if (
            block.beforeValue !== undefined &&
            block.afterValue !== undefined &&
            Number.isFinite(block.beforeValue) &&
            Number.isFinite(block.afterValue)
          ) {
            const pctMatches = [
              ...block.deltaDisplay.matchAll(
                /([+-])?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*%/g,
              ),
            ]
            const isPctUnit =
              /%|percent/i.test(block.unit ?? '') ||
              block.beforeDisplay.includes('%') ||
              block.afterDisplay.includes('%')
            const expectedDiff = block.afterValue - block.beforeValue
            const expectedRelPct =
              block.beforeValue !== 0
                ? (expectedDiff / Math.abs(block.beforeValue)) * 100
                : null
            for (const m of pctMatches) {
              const rawSign = m[1] as string | undefined
              const rawFrac = m[3] as string | undefined
              const signStr = rawSign ?? ''
              const magnitude = Number(
                `${m[2].replaceAll(',', '')}${rawFrac !== undefined ? `.${rawFrac}` : ''}`,
              )
              const signedVal = signStr === '-' ? -magnitude : magnitude
              const decimals = rawFrac?.length ?? 0
              const tol = 0.55 * 10 ** -decimals
              const matchesRel =
                expectedRelPct !== null &&
                (signStr !== ''
                  ? Math.abs(signedVal - expectedRelPct) <= tol
                  : Math.abs(magnitude - Math.abs(expectedRelPct)) <= tol)
              const matchesPts =
                isPctUnit &&
                (signStr !== ''
                  ? Math.abs(signedVal - expectedDiff) <= tol
                  : Math.abs(magnitude - Math.abs(expectedDiff)) <= tol)
              if (!matchesRel && !matchesPts) {
                reasons.push(
                  `${prefix}.deltaDisplay "${block.deltaDisplay}" percentage is inconsistent with beforeValue (${block.beforeValue}) and afterValue (${block.afterValue}).`,
                )
              }
            }
          }
        }
        break
      }
      case 'vote_breakdown': {
        checkProseMoney(
          `${prefix}.summary`,
          block.summary,
          allVerifiedQuoteMoney,
        )
        block.rollCall?.forEach((entry, entryIdx) => {
          checkProseMoney(
            `${prefix}.rollCall[${entryIdx}].member`,
            entry.member,
            allVerifiedQuoteMoney,
          )
        })
        const citation = verifiedById.get(block.citationId)
        if (citation === undefined) {
          reasons.push(
            `${prefix} references unverified citation "${block.citationId}".`,
          )
          break
        }
        if (!VOTE_DOC_KINDS.has(citation.docKind)) {
          reasons.push(
            citation.docKind === 'agenda' || citation.docKind === 'notice'
              ? `${prefix} cannot be cited only to an agenda or notice; requires minutes, ordinance, resolution, order, or video_transcript.`
              : `${prefix} requires a minutes, ordinance, resolution, order, or video_transcript citation (got "${citation.docKind}").`,
          )
        }
        const extracted = extractVoteIntegers(citation.quote)
        const checkVoteCount = (
          field: 'yes' | 'no' | 'abstain' | 'absent',
          value: number | undefined,
        ) => {
          if (value === undefined) return
          if (!Number.isInteger(value) || value < 0) {
            reasons.push(`${prefix}.${field} must be a non-negative integer.`)
            return
          }
          // Default 0 for abstain/absent (or 0 no/abstain/absent on unanimous vote)
          if (
            value === 0 &&
            (field === 'abstain' ||
              field === 'absent' ||
              (field === 'no' && extracted.unanimous))
          ) {
            return
          }
          if (!extracted.numbers.has(value)) {
            reasons.push(
              `${prefix}.${field} (${value}) does not appear in cited quote "${citation.id}".`,
            )
          }
        }
        checkVoteCount('yes', block.yes)
        checkVoteCount('no', block.no)
        checkVoteCount('abstain', block.abstain)
        checkVoteCount('absent', block.absent)

        if (block.yes !== undefined && block.no !== undefined) {
          if (block.outcome === 'passed' && block.yes <= block.no) {
            reasons.push(
              `${prefix} outcome "passed" contradicts vote tally (yes: ${block.yes}, no: ${block.no}).`,
            )
          }
          if (block.outcome === 'failed' && block.yes > block.no) {
            reasons.push(
              `${prefix} outcome "failed" contradicts vote tally (yes: ${block.yes}, no: ${block.no}).`,
            )
          }
        }
        if (
          (block.outcome === 'passed' || block.outcome === 'failed') &&
          !DISPOSITION_EVIDENCE_PATTERN.test(citation.quote)
        ) {
          reasons.push(
            `Disposition evidence: ${prefix} outcome "${block.outcome}" requires cited quote "${citation.id}" to contain vote or disposition wording.`,
          )
        }
        break
      }
      case 'decision_timeline': {
        block.steps.forEach((step, stepIdx) => {
          const stepPrefix = `visualBlocks[${blockIdx}].steps[${stepIdx}]`
          checkProseMoney(`${stepPrefix}.label`, step.label, allVerifiedQuoteMoney)
          if (step.date !== undefined && !isValidIsoDay(step.date)) {
            reasons.push(
              `${stepPrefix}.date "${step.date}" must be a valid YYYY-MM-DD date.`,
            )
          }
          if (step.citationId !== undefined && !verifiedById.has(step.citationId)) {
            reasons.push(
              `${stepPrefix} references unverified citation "${step.citationId}".`,
            )
          }
        })
        break
      }
      case 'action_window': {
        checkProseMoney(
          `${prefix}.actionLabel`,
          block.actionLabel,
          allVerifiedQuoteMoney,
        )
        checkProseMoney(
          `${prefix}.howToParticipate`,
          block.howToParticipate,
          allVerifiedQuoteMoney,
        )
        if (block.timeDisplay !== undefined) {
          checkProseMoney(
            `${prefix}.timeDisplay`,
            block.timeDisplay,
            allVerifiedQuoteMoney,
          )
        }
        if (block.location !== undefined) {
          checkProseMoney(
            `${prefix}.location`,
            block.location,
            allVerifiedQuoteMoney,
          )
        }
        if (!verifiedById.has(block.citationId)) {
          reasons.push(
            `${prefix} references unverified citation "${block.citationId}".`,
          )
        }
        if (!isValidIsoDay(block.deadlineDay)) {
          reasons.push(
            `${prefix} deadlineDay "${block.deadlineDay}" must be YYYY-MM-DD.`,
          )
        }
        break
      }
      case 'impact_map': {
        checkProseMoney(`${prefix}.title`, block.title, allVerifiedQuoteMoney)
        block.areas.forEach((area, areaIdx) => {
          checkProseMoney(
            `${prefix}.areas[${areaIdx}].label`,
            area.label,
            allVerifiedQuoteMoney,
          )
          if (area.detail !== undefined) {
            checkProseMoney(
              `${prefix}.areas[${areaIdx}].detail`,
              area.detail,
              allVerifiedQuoteMoney,
            )
          }
        })
        if (!verifiedById.has(block.citationId)) {
          reasons.push(
            `${prefix} references unverified citation "${block.citationId}".`,
          )
        }
        break
      }
      case 'missing_record': {
        checkProseMoney(
          `${prefix}.expectedRecord`,
          block.expectedRecord,
          allVerifiedQuoteMoney,
        )
        block.checkedSources.forEach((src, srcIdx) => {
          checkProseMoney(
            `${prefix}.checkedSources[${srcIdx}].name`,
            src.name,
            allVerifiedQuoteMoney,
          )
        })
        if (
          block.nextCheckDay !== undefined &&
          !isValidIsoDay(block.nextCheckDay)
        ) {
          reasons.push(
            `${prefix} nextCheckDay "${block.nextCheckDay}" must be YYYY-MM-DD.`,
          )
        }
        break
      }
    }
  })

  // 3. Per-EventKind Qualifying Document-Type Status Law
  const citationDocKinds = verifiedCitations.map((c) => c.docKind)
  const rawCitationDocKinds = candidate.citations.map((c) => c.docKind)
  const effectiveCitations =
    verifiedCitations.length > 0 ? verifiedCitations : candidate.citations

  if (
    (candidate.proposedState === 'outcome_verified' ||
      OFFICIAL_OUTCOME_EVENT_KINDS.has(candidate.eventKind)) &&
    effectiveCitations.length > 0 &&
    effectiveCitations.every(
      (c) => c.docKind === 'agenda' || c.docKind === 'notice',
    )
  ) {
    reasons.push(
      `Document-type law: agenda or notice records cannot support state "${candidate.proposedState}" or eventKind "${candidate.eventKind}".`,
    )
  }

  if (
    candidate.proposedState === 'outcome_verified' &&
    !OUTCOME_VERIFIED_ALLOWED_EVENT_KINDS.has(candidate.eventKind)
  ) {
    reasons.push(
      `Document-type law: eventKind "${candidate.eventKind}" cannot set state "outcome_verified".`,
    )
  }

  switch (candidate.eventKind) {
    case 'voted':
    case 'adopted':
    case 'denied': {
      const qualifyingVoteCitations = effectiveCitations.filter((c) =>
        VOTE_DOC_KINDS.has(c.docKind),
      )
      if (qualifyingVoteCitations.length === 0) {
        reasons.push(
          `Document-type law: eventKind "${candidate.eventKind}" requires a minutes, ordinance, resolution, order, or video_transcript citation.`,
        )
      } else if (
        !qualifyingVoteCitations.some((c) =>
          DISPOSITION_EVIDENCE_PATTERN.test(c.quote),
        )
      ) {
        reasons.push(
          `Disposition evidence: eventKind "${candidate.eventKind}" requires a qualifying quote containing vote or disposition language (not boilerplate).`,
        )
      }
      break
    }
    case 'contract_awarded': {
      const hasQualifyingContractDoc = effectiveCitations.some((c) =>
        CONTRACT_AWARD_DOC_KINDS.has(c.docKind),
      )
      if (!hasQualifyingContractDoc) {
        reasons.push(
          'Document-type law: contract_awarded requires a contract, minutes, resolution, or order citation.',
        )
      }
      break
    }
    case 'payment_recorded': {
      const hasPaymentDoc = effectiveCitations.some((c) =>
        PAYMENT_DOC_KINDS.has(c.docKind),
      )
      if (!hasPaymentDoc) {
        reasons.push(
          'Document-type law: payment_recorded requires at least one payment or audit citation.',
        )
      }
      break
    }
    case 'audit_finding': {
      const hasAuditDoc = effectiveCitations.some((c) => c.docKind === 'audit')
      if (!hasAuditDoc) {
        reasons.push(
          'Document-type law: audit_finding requires at least one audit citation.',
        )
      }
      break
    }
    case 'deferred':
    case 'withdrawn': {
      const hasQualifyingDeferDoc = effectiveCitations.some(
        (c) =>
          DEFER_WITHDRAW_DOC_KINDS.has(c.docKind) ||
          ((c.docKind === 'agenda' || c.docKind === 'notice') &&
            DEFER_WITHDRAW_QUOTE_PATTERN.test(c.quote)),
      )
      if (!hasQualifyingDeferDoc) {
        reasons.push(
          `Document-type law: eventKind "${candidate.eventKind}" requires minutes/order/resolution/video_transcript, or an agenda/notice quote explicitly stating deferral or withdrawal.`,
        )
      }
      break
    }
    case 'correction': {
      if (candidate.proposedState === 'outcome_verified') {
        const hasOutcomeDoc = effectiveCitations.some(
          (c) => c.docKind !== 'agenda' && c.docKind !== 'notice' && c.docKind !== 'other',
        )
        if (!hasOutcomeDoc) {
          reasons.push(
            'Document-type law: correction setting outcome_verified requires a qualifying outcome document citation.',
          )
        }
      }
      break
    }
    default:
      break
  }

  const hasVideoCitation =
    citationDocKinds.includes('video_transcript') ||
    rawCitationDocKinds.includes('video_transcript')
  if (hasVideoCitation && candidate.sourceBasis !== 'meeting_video') {
    reasons.push(
      'Document-type law: video_transcript citations must use sourceBasis "meeting_video", not "official_record".',
    )
  }
  if (
    candidate.sourceBasis === 'meeting_video' &&
    !isPureMissingRecord &&
    !hasVideoCitation
  ) {
    reasons.push(
      'Document-type law: sourceBasis "meeting_video" requires at least one video_transcript citation.',
    )
  }

  // 4. Matter Identity / Anti-False-Merge Check
  if (
    candidate.anchorType !== 'none' &&
    normalizeAnchorValue(candidate.anchorValue).length === 0
  ) {
    reasons.push(
      `anchorType "${candidate.anchorType}" requires a non-empty anchorValue.`,
    )
  }
  if (existingMatter !== null) {
    if (existingMatter.bodySlug !== candidate.bodySlug) {
      reasons.push(
        `Matter identity mismatch: existing matter "${existingMatter.matterKey}" belongs to body "${existingMatter.bodySlug}", not "${candidate.bodySlug}".`,
      )
    }
    // Whenever an existing matter lacks a matching hard anchor (including an
    // unanchored existing matter receiving a new hard anchor), require
    // attestation.matterLinkConfirmed === true.
    const exactHardAnchorMatch =
      existingMatter.anchorType !== 'none' &&
      candidate.anchorType === existingMatter.anchorType &&
      normalizeAnchorValue(existingMatter.anchorValue).length > 0 &&
      normalizeAnchorValue(candidate.anchorValue) ===
        normalizeAnchorValue(existingMatter.anchorValue)
    if (!exactHardAnchorMatch && attestation?.matterLinkConfirmed !== true) {
      reasons.push(
        existingMatter.anchorType !== 'none'
          ? `Anti-false-merge: existing matter "${existingMatter.matterKey}" has anchor ${existingMatter.anchorType}:${existingMatter.anchorValue ?? ''}; candidate must match hard anchor or have reviewer matterLinkConfirmed.`
          : `Anti-false-merge: merging into unanchored matter "${existingMatter.matterKey}" requires reviewer matterLinkConfirmed.`,
      )
    }

    // Stale event guard
    if (
      candidate.eventKind !== 'correction' &&
      isValidIsoDay(candidate.eventDay) &&
      isValidIsoDay(existingMatter.latestEventDay) &&
      candidate.eventDay < existingMatter.latestEventDay
    ) {
      reasons.push(
        `Stale event rejected: eventDay "${candidate.eventDay}" is older than existing latestEventDay "${existingMatter.latestEventDay}" (use eventKind "correction" to amend history).`,
      )
    }

    // Forbid meeting_video from displacing an existing official_record outcome
    const existingHasOfficialOutcome =
      existingMatter.sourceBasis === 'official_record' &&
      (existingMatter.state === 'outcome_verified' ||
        existingMatter.state === 'deferred' ||
        existingMatter.state === 'withdrawn')
    if (
      candidate.sourceBasis === 'meeting_video' &&
      existingHasOfficialOutcome
    ) {
      reasons.push(
        `Video-to-minutes law: meeting_video cannot overwrite or displace an existing official_record outcome (${existingMatter.state}).`,
      )
    }
  }

  // Future outcome guard
  if (
    FUTURE_DISALLOWED_OUTCOME_EVENT_KINDS.has(candidate.eventKind) &&
    isValidIsoDay(candidate.eventDay) &&
    isValidIsoDay(today) &&
    candidate.eventDay > today
  ) {
    reasons.push(
      `Future outcome rejected: eventKind "${candidate.eventKind}" cannot carry a future eventDay (${candidate.eventDay} > ${today}).`,
    )
  }

  // 5. Independent Cross-Provider Review Attestation (Strict Allowlist & Model Cross-Check)
  if (attestation === null) {
    reasons.push(
      'Missing independent review attestation for this payloadHash and evidenceHash.',
    )
  } else if (attestation.verdict !== 'approved') {
    reasons.push(
      `Review attestation verdict is "${attestation.verdict}"; only "approved" candidates may publish.`,
    )
  } else {
    const writerResolved = resolveVerifiedProvider(
      'Writer',
      candidate.writerProvider,
      candidate.writerModel,
    )
    const reviewerResolved = resolveVerifiedProvider(
      'Reviewer',
      attestation.reviewerProvider,
      attestation.reviewerModel,
    )
    if (!writerResolved.ok) {
      reasons.push(writerResolved.reason)
    }
    if (!reviewerResolved.ok) {
      reasons.push(reviewerResolved.reason)
    }
    if (writerResolved.ok && reviewerResolved.ok) {
      if (writerResolved.family === reviewerResolved.family) {
        reasons.push(
          `Independent cross-provider review required: writer and reviewer both belong to provider family "${writerResolved.family}".`,
        )
      }
      if (
        normalizeModelId(candidate.writerModel) ===
        normalizeModelId(attestation.reviewerModel)
      ) {
        reasons.push(
          `Independent review required: writer and reviewer cannot share identical model "${normalizeModelId(candidate.writerModel)}".`,
        )
      }
    }
  }

  // 6. Zero HTML/XSS/Markdown & Neutrality Lint (including priorityRationale & missingRecordReason)
  const textFieldsToLint: Array<{
    field: string
    text: string
    checkNeutrality: boolean
  }> = [
    { field: 'title', text: candidate.title, checkNeutrality: true },
    {
      field: 'plainSummary',
      text: candidate.plainSummary,
      checkNeutrality: true,
    },
    {
      field: 'priorityRationale',
      text: candidate.priorityRationale,
      checkNeutrality: true,
    },
    ...collectVisualBlockTexts(candidate.visualBlocks).map((entry) => ({
      ...entry,
      checkNeutrality: true,
    })),
  ]
  if (candidate.missingRecordReason !== undefined) {
    textFieldsToLint.push({
      field: 'missingRecordReason',
      text: candidate.missingRecordReason,
      checkNeutrality: true,
    })
  }
  if (candidate.publicRecordsDraft !== undefined) {
    textFieldsToLint.push(
      {
        field: 'publicRecordsDraft.recipientName',
        text: candidate.publicRecordsDraft.recipientName,
        checkNeutrality: false,
      },
      {
        field: 'publicRecordsDraft.subject',
        text: candidate.publicRecordsDraft.subject,
        checkNeutrality: false,
      },
      {
        field: 'publicRecordsDraft.bodyText',
        text: candidate.publicRecordsDraft.bodyText,
        checkNeutrality: false,
      },
    )
  }

  for (const entry of textFieldsToLint) {
    for (const rule of HTML_OR_XSS_PATTERNS) {
      if (rule.pattern.test(entry.text)) {
        reasons.push(`Forbidden ${rule.label} detected in ${entry.field}.`)
      }
    }
    if (entry.checkNeutrality) {
      const partisan = PARTISAN_PATTERN.exec(neutralityText(entry.text, verifiedCitations))
      if (partisan !== null) {
        reasons.push(
          `Non-neutral or editorializing wording "${partisan[0]}" detected in ${entry.field}.`,
        )
      }
    }
  }

  // 7. State Machine Transition Guard
  if (
    !isValidMatterTransition(
      existingMatter?.state ?? null,
      candidate.proposedState,
      candidate.eventKind,
    )
  ) {
    reasons.push(
      `Invalid state transition from "${existingMatter?.state ?? 'none'}" to "${candidate.proposedState}".`,
    )
  }
  if (
    candidate.proposedState === 'in_committee' &&
    candidate.scheduledDay !== undefined &&
    candidate.scheduledDay < today
  ) {
    reasons.push(
      `in_committee matter cannot carry a past scheduledDay (${candidate.scheduledDay} < ${today}).`,
    )
  }
  if (
    candidate.proposedState === 'upcoming' &&
    (candidate.scheduledDay === undefined ||
      !isValidIsoDay(candidate.scheduledDay))
  ) {
    reasons.push(
      'upcoming matter requires a valid YYYY-MM-DD scheduledDay.',
    )
  }
  if (candidate.proposedState === 'record_missing') {
    if (candidate.eventKind !== 'missing_record') {
      reasons.push(
        `record_missing matter requires eventKind "missing_record" (got "${candidate.eventKind}").`,
      )
    }
    const missingBlocks = candidate.visualBlocks.filter(
      (block): block is Extract<V3VisualBlock, { kind: 'missing_record' }> =>
        block.kind === 'missing_record',
    )
    if (missingBlocks.length === 0) {
      reasons.push(
        'record_missing matter requires at least one missing_record visual block.',
      )
    }
    const allCheckedSources: V3CheckedSource[] = [
      ...(candidate.checkedSources ?? []),
      ...missingBlocks.flatMap((block) => block.checkedSources),
    ]
    const validCheckedCount = allCheckedSources.filter(
      (src) =>
        src.name.trim().length > 0 &&
        src.url !== undefined &&
        isValidHttpsUrl(src.url),
    ).length
    if (validCheckedCount < 1) {
      reasons.push(
        'record_missing matter requires at least one checkedSources entry with a non-empty name and valid https:// URL.',
      )
    }
  }

  return {
    ok: reasons.length === 0,
    reasons,
    verifiedCitations,
  }
}

function voteBlocksFingerprint(blocks: ReadonlyArray<V3VisualBlock>): string {
  const votes = blocks
    .filter(
      (b): b is Extract<V3VisualBlock, { kind: 'vote_breakdown' }> =>
        b.kind === 'vote_breakdown',
    )
    .map(({ citationId: _ignored, ...rest }) => rest)
  return canonicalizeJson(votes)
}

function mergeCheckedSources(
  existing: ReadonlyArray<V3CheckedSource>,
  incoming: ReadonlyArray<V3CheckedSource>,
): V3CheckedSource[] {
  const byKey = new Map<string, V3CheckedSource>()
  for (const src of existing) {
    byKey.set(`${src.name}\u0000${src.url ?? ''}`, src)
  }
  for (const src of incoming) {
    const key = `${src.name}\u0000${src.url ?? ''}`
    const prev = byKey.get(key)
    if (prev === undefined || src.checkedAt >= prev.checkedAt) {
      byKey.set(key, src)
    }
  }
  return [...byKey.values()]
    .sort((a, b) => b.checkedAt - a.checkedAt)
    .slice(0, 50)
}

function buildSearchText(candidate: V3CandidatePayload): string {
  return [
    candidate.title,
    candidate.plainSummary,
    candidate.bodySlug,
    candidate.jurisdictionSlug,
    candidate.category,
    candidate.anchorValue ?? '',
    ...candidate.trackerSlugs,
  ]
    .filter((part) => part.trim().length > 0)
    .join(' ')
    .slice(0, 4000)
}

export const recordReviewAttestation = internalMutation({
  args: {
    payloadHash: v.string(),
    evidenceHash: v.string(),
    verdict: v3ReviewVerdict,
    reviewerProvider: v.string(),
    reviewerModel: v.string(),
    matterLinkConfirmed: v.boolean(),
    notes: v.string(),
    harnessVersion: v.string(),
  },
  returns: v.object({
    attestationId: v.id('v3ReviewAttestations'),
  }),
  handler: async (ctx, args) => {
    const now = Date.now()
    const attestationId = await ctx.db.insert('v3ReviewAttestations', {
      payloadHash: args.payloadHash,
      evidenceHash: args.evidenceHash,
      verdict: args.verdict,
      reviewerProvider: args.reviewerProvider,
      reviewerModel: args.reviewerModel,
      matterLinkConfirmed: args.matterLinkConfirmed,
      notes: args.notes,
      harnessVersion: args.harnessVersion,
      createdAt: now,
    })

    const pendingRows = await ctx.db
      .query('v3PendingReviews')
      .withIndex('by_payloadHash_and_evidenceHash', (q) =>
        q
          .eq('payloadHash', args.payloadHash)
          .eq('evidenceHash', args.evidenceHash),
      )
      .take(10)
    const nextStatus =
      args.verdict === 'approved' ? ('attested' as const) : ('rejected' as const)
    for (const pending of pendingRows) {
      await ctx.db.patch('v3PendingReviews', pending._id, {
        status: nextStatus,
        claimExpiresAt: undefined,
        updatedAt: now,
      })
    }

    return { attestationId }
  },
})

export const submitCandidate = internalMutation({
  args: {
    candidate: v3CandidatePayload,
    today: v.optional(v.string()),
    now: v.optional(v.number()),
    jobId: v.optional(v.id('v3WorkQueue')),
    leaseToken: v.optional(v.string()),
  },
  returns: v.union(
    v.object({
      accepted: v.literal(true),
      reasons: v.array(v.string()),
      payloadHash: v.string(),
      evidenceHash: v.string(),
      matterId: v.id('v3Matters'),
      eventId: v.id('v3MatterEvents'),
      correctionId: v.optional(v.id('v3Corrections')),
    }),
    v.object({
      accepted: v.literal(false),
      reasons: v.array(v.string()),
      payloadHash: v.string(),
      evidenceHash: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    const { candidate } = args
    const now = args.now ?? Date.now()
    const today = args.today ?? chicagoTodayFromMs(now)

    const payloadHash = await computePayloadHash(candidate)
    const evidenceHash = await computeEvidenceHash(
      candidate.citations.map((c) => ({
        sourceDocumentId: c.sourceDocumentId,
        contentHash: c.contentHash,
      })),
    )

    // Optional transactional lease fencing + job scope binding (required over HTTP)
    if (args.jobId !== undefined || args.leaseToken !== undefined) {
      let leaseError: string | null = null
      if (args.jobId === undefined || args.leaseToken === undefined) {
        leaseError =
          'Both jobId and leaseToken are required for lease-fenced submission.'
      } else {
        const job = await ctx.db.get('v3WorkQueue', args.jobId)
        if (job === null) {
          leaseError = 'Lease fencing failed: queue job not found.'
        } else if (job.status !== 'leased' || job.leaseToken !== args.leaseToken) {
          leaseError = 'Lease fencing failed: invalid or revoked lease token.'
        } else if ((job.leaseExpiresAt ?? 0) < now) {
          leaseError = 'Lease fencing failed: job lease has expired.'
        } else if (job.bodySlug !== candidate.bodySlug) {
          leaseError = `Lease scope mismatch: queue job belongs to body "${job.bodySlug}", not "${candidate.bodySlug}".`
        } else {
          const allowedMatterKeys = new Set<string>()
          if (job.matterKey !== undefined && job.matterKey.trim().length > 0) {
            allowedMatterKeys.add(job.matterKey)
          }
          try {
            const parsedPayload: unknown = JSON.parse(job.payloadJson)
            if (
              typeof parsedPayload === 'object' &&
              parsedPayload !== null &&
              !Array.isArray(parsedPayload)
            ) {
              const record = parsedPayload as Record<string, unknown>
              if (Array.isArray(record.matterKeys)) {
                for (const key of record.matterKeys) {
                  if (typeof key === 'string' && key.trim().length > 0) {
                    allowedMatterKeys.add(key)
                  }
                }
              }
            }
          } catch {
            // Ignore malformed payloadJson when checking optional matterKeys
          }
          if (
            allowedMatterKeys.size > 0 &&
            !allowedMatterKeys.has(candidate.matterKey)
          ) {
            leaseError = `Lease scope mismatch: queue job is scoped to matter(s) [${[...allowedMatterKeys].join(', ')}], not "${candidate.matterKey}".`
          }
        }
      }
      if (leaseError !== null) {
        await ctx.db.insert('v3GateLogs', {
          matterKey: candidate.matterKey,
          payloadHash,
          outcome: 'rejected',
          reasons: [leaseError],
          writerModel: candidate.writerModel,
          harnessVersion: candidate.harnessVersion,
          createdAt: now,
        })
        return {
          accepted: false as const,
          reasons: [leaseError],
          payloadHash,
          evidenceHash,
        }
      }
    }

    // Load referenced source/worker documents AND their verified v3DocumentMeta rows
    const docsById = new Map<string, GateSourceDoc>()
    const uniqueDocIds = [
      ...new Set(candidate.citations.map((c) => c.sourceDocumentId)),
    ]
    for (const docId of uniqueDocIds) {
      const sourceDocId = ctx.db.normalizeId('sourceDocuments', docId)
      if (sourceDocId !== null) {
        const [doc, meta] = await Promise.all([
          ctx.db.get('sourceDocuments', sourceDocId),
          ctx.db
            .query('v3DocumentMeta')
            .withIndex('by_sourceDocumentId', (q) =>
              q.eq('sourceDocumentId', sourceDocId),
            )
            .unique(),
        ])
        if (doc !== null) {
          docsById.set(doc._id, {
            _id: doc._id,
            contentHash: doc.contentHash,
            extractedText: doc.extractedText,
            reparsedText: doc.reparsedText,
            url: doc.url,
            meta:
              meta === null
                ? null
                : {
                    bodySlug: meta.bodySlug,
                    jurisdictionSlug: meta.jurisdictionSlug,
                    docKind: meta.docKind,
                    provenance: meta.provenance,
                    url: meta.url,
                  },
          })
        }
        continue
      }

      const workerDocId = ctx.db.normalizeId('v3WorkerDocuments', docId)
      if (workerDocId !== null) {
        const [wdoc, meta] = await Promise.all([
          ctx.db.get('v3WorkerDocuments', workerDocId),
          ctx.db
            .query('v3DocumentMeta')
            .withIndex('by_workerDocumentId', (q) =>
              q.eq('workerDocumentId', workerDocId),
            )
            .unique(),
        ])
        if (wdoc !== null) {
          docsById.set(wdoc._id, {
            _id: wdoc._id,
            contentHash: wdoc.contentHash,
            extractedText: wdoc.extractedText,
            url: wdoc.url,
            meta:
              meta === null
                ? null
                : {
                    bodySlug: meta.bodySlug,
                    jurisdictionSlug: meta.jurisdictionSlug,
                    docKind: meta.docKind,
                    // Defense in depth: v3WorkerDocuments can never claim server_verified provenance.
                    provenance: 'worker_supplied',
                    url: meta.url,
                  },
          })
        }
      }
    }

    // Load body contract for per-body host policy + lag days
    const [bodyForPolicy, sourceForPolicy] = await Promise.all([
      ctx.db
        .query('v3Bodies')
        .withIndex('by_slug', (q) => q.eq('slug', candidate.bodySlug))
        .unique(),
      ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', candidate.bodySlug))
        .unique(),
    ])
    const bodyAllowedHosts = resolveBodyAllowedHosts(
      bodyForPolicy,
      sourceForPolicy,
      sourceConfig(candidate.bodySlug),
    )
    const bodyAllowedVideoHosts = resolveBodyAllowedVideoHosts(bodyForPolicy)

    // Load existing matter, replay check, slug holder, legacy redirect conflicts, and newest attestation
    const [existingMatter, existingEventByPayload, slugHolder, newestAttestation] =
      await Promise.all([
        ctx.db
          .query('v3Matters')
          .withIndex('by_matterKey', (q) =>
            q.eq('matterKey', candidate.matterKey),
          )
          .unique(),
        ctx.db
          .query('v3MatterEvents')
          .withIndex('by_payloadHash', (q) => q.eq('payloadHash', payloadHash))
          .first(),
        ctx.db
          .query('v3Matters')
          .withIndex('by_slug', (q) => q.eq('slug', candidate.slug))
          .first(),
        ctx.db
          .query('v3ReviewAttestations')
          .withIndex('by_payloadHash_and_evidenceHash', (q) =>
            q.eq('payloadHash', payloadHash).eq('evidenceHash', evidenceHash),
          )
          .order('desc')
          .first(),
      ])

    const legacyRedirectConflicts: Array<{
      legacySlug: string
      ownerMatterKey: string
    }> = []
    for (const legacySlug of candidate.legacyReceiptSlugs ?? []) {
      const existingRedirect = await ctx.db
        .query('v3LegacyRedirects')
        .withIndex('by_legacySlug', (q) => q.eq('legacySlug', legacySlug))
        .unique()
      if (
        existingRedirect !== null &&
        existingRedirect.matterKey !== candidate.matterKey
      ) {
        legacyRedirectConflicts.push({
          legacySlug,
          ownerMatterKey: existingRedirect.matterKey,
        })
      }
    }

    const chosenAttestation: Doc<'v3ReviewAttestations'> | null =
      newestAttestation ?? null

    const evaluation = evaluateCandidate({
      candidate,
      docsById,
      existingMatter:
        existingMatter === null
          ? null
          : {
              matterKey: existingMatter.matterKey,
              slug: existingMatter.slug,
              bodySlug: existingMatter.bodySlug,
              state: existingMatter.state,
              sourceBasis: existingMatter.sourceBasis,
              anchorType: existingMatter.anchorType,
              anchorValue: existingMatter.anchorValue,
              scheduledDay: existingMatter.scheduledDay,
              latestEventDay: existingMatter.latestEventDay,
            },
      attestation:
        chosenAttestation === null
          ? null
          : {
              verdict: chosenAttestation.verdict,
              reviewerProvider: chosenAttestation.reviewerProvider,
              reviewerModel: chosenAttestation.reviewerModel,
              matterLinkConfirmed: chosenAttestation.matterLinkConfirmed,
            },
      today,
      ...(bodyForPolicy !== null || sourceForPolicy !== null
        ? {
            allowedHosts: bodyAllowedHosts,
            allowedVideoHosts: bodyAllowedVideoHosts,
          }
        : {}),
      duplicatePayloadExists: existingEventByPayload !== null,
      slugConflictMatterKey: slugHolder?.matterKey ?? null,
      legacyRedirectConflicts,
    })

    if (!evaluation.ok || chosenAttestation === null) {
      const reasons =
        evaluation.reasons.length > 0
          ? evaluation.reasons
          : ['Missing review attestation.']
      await ctx.db.insert('v3GateLogs', {
        matterKey: candidate.matterKey,
        payloadHash,
        outcome: 'rejected',
        reasons,
        writerModel: candidate.writerModel,
        reviewerModel: chosenAttestation?.reviewerModel,
        harnessVersion: candidate.harnessVersion,
        createdAt: now,
      })
      return {
        accepted: false as const,
        reasons,
        payloadHash,
        evidenceHash,
      }
    }

    // Check previous latest event for video-to-minutes reconciliation
    const previousLatestEvent =
      existingMatter?.latestEventId !== undefined
        ? await ctx.db.get('v3MatterEvents', existingMatter.latestEventId)
        : null

    let replacesEventId: Id<'v3MatterEvents'> | undefined
    let correctionReason: string | undefined
    const hasOfficialReconcileDoc = evaluation.verifiedCitations.some((c) =>
      OFFICIAL_MINUTES_RECONCILE_DOC_KINDS.has(c.docKind),
    )
    if (
      previousLatestEvent !== null &&
      existingMatter !== null &&
      previousLatestEvent.sourceBasis === 'meeting_video' &&
      candidate.sourceBasis === 'official_record' &&
      hasOfficialReconcileDoc
    ) {
      const substantiveChange =
        existingMatter.state !== candidate.proposedState ||
        previousLatestEvent.eventKind !== candidate.eventKind ||
        previousLatestEvent.plainSummary.trim() !==
          candidate.plainSummary.trim() ||
        previousLatestEvent.headline.trim() !== candidate.title.trim() ||
        voteBlocksFingerprint(previousLatestEvent.visualBlocks) !==
          voteBlocksFingerprint(candidate.visualBlocks)
      if (substantiveChange) {
        replacesEventId = previousLatestEvent._id
        correctionReason =
          'Official record superseded earlier meeting video summary.'
      }
    }

    // Compute expectedOutcomeByDay from body contract when scheduledDay exists
    const lagDays = bodyForPolicy?.expectedMinutesLagDays ?? 21

    const enteringCommittee = candidate.proposedState === 'in_committee'
    const effectiveScheduledDay = enteringCommittee
      ? undefined
      : (candidate.scheduledDay ?? existingMatter?.scheduledDay)
    const expectedOutcomeByDay = enteringCommittee
      ? undefined
      : effectiveScheduledDay !== undefined &&
          isValidIsoDay(effectiveScheduledDay)
        ? addDaysIso(effectiveScheduledDay, lagDays)
        : existingMatter?.expectedOutcomeByDay

    // Always initialize nextCheckAt whenever a matter enters awaiting_record
    const computedNextCheckAt =
      candidate.proposedState === 'awaiting_record'
        ? existingMatter?.state === 'awaiting_record' &&
          existingMatter.nextCheckAt !== undefined
          ? existingMatter.nextCheckAt
          : computeNextOutcomeCheckAt(effectiveScheduledDay ?? today, now)
        : undefined

    const blockCheckedSources = candidate.visualBlocks.flatMap((block) =>
      block.kind === 'missing_record' ? block.checkedSources : [],
    )
    const mergedCheckedSources = mergeCheckedSources(
      existingMatter?.checkedSources ?? [],
      [...(candidate.checkedSources ?? []), ...blockCheckedSources],
    )
    const mergedLegacySlugs = [
      ...new Set([
        ...(existingMatter?.legacyReceiptSlugs ?? []),
        ...(candidate.legacyReceiptSlugs ?? []),
      ]),
    ]
    const mergedTrackers = [
      ...new Set([
        ...(existingMatter?.trackerSlugs ?? []),
        ...candidate.trackerSlugs,
      ]),
    ]

    const alertEligible =
      candidate.alertRecommended &&
      candidate.priorityScore >= MIN_INSTANT_ALERT_PRIORITY_SCORE &&
      candidate.proposedState !== 'awaiting_record' &&
      candidate.proposedState !== 'record_missing' &&
      candidate.proposedState !== 'in_committee'

    const searchText = buildSearchText(candidate)

    // Preserve existing slug unless explicitly changed; if changed, record old slug in v3LegacyRedirects
    const targetSlug = candidate.slug

    let matterId: Id<'v3Matters'>
    if (existingMatter === null) {
      matterId = await ctx.db.insert('v3Matters', {
        matterKey: candidate.matterKey,
        slug: targetSlug,
        bodySlug: candidate.bodySlug,
        jurisdictionSlug: candidate.jurisdictionSlug,
        category: candidate.category,
        title: candidate.title,
        plainSummary: candidate.plainSummary,
        state: candidate.proposedState,
        anchorType: candidate.anchorType,
        ...(candidate.anchorValue === undefined
          ? {}
          : { anchorValue: candidate.anchorValue }),
        ...(effectiveScheduledDay === undefined
          ? {}
          : { scheduledDay: effectiveScheduledDay }),
        ...(expectedOutcomeByDay === undefined
          ? {}
          : { expectedOutcomeByDay }),
        latestEventDay: candidate.eventDay,
        sourceBasis: candidate.sourceBasis,
        priorityScore: candidate.priorityScore,
        priorityRationale: candidate.priorityRationale,
        alertEligible,
        checkedSources: mergedCheckedSources,
        lastCheckedAt: now,
        ...(computedNextCheckAt === undefined
          ? {}
          : { nextCheckAt: computedNextCheckAt }),
        trackerSlugs: mergedTrackers,
        legacyReceiptSlugs: mergedLegacySlugs,
        harnessVersion: candidate.harnessVersion,
        updatedAt: now,
        searchText,
      })
    } else {
      matterId = existingMatter._id
      await ctx.db.patch('v3Matters', matterId, {
        slug: targetSlug,
        title: candidate.title,
        plainSummary: candidate.plainSummary,
        state: candidate.proposedState,
        anchorType:
          candidate.anchorType !== 'none'
            ? candidate.anchorType
            : existingMatter.anchorType,
        ...(candidate.anchorType !== 'none' &&
        candidate.anchorValue !== undefined
          ? { anchorValue: candidate.anchorValue }
          : {}),
        ...(enteringCommittee
          ? { scheduledDay: undefined, expectedOutcomeByDay: undefined }
          : {
              ...(effectiveScheduledDay === undefined
                ? {}
                : { scheduledDay: effectiveScheduledDay }),
              ...(expectedOutcomeByDay === undefined
                ? {}
                : { expectedOutcomeByDay }),
            }),
        latestEventDay:
          candidate.eventDay >= existingMatter.latestEventDay
            ? candidate.eventDay
            : existingMatter.latestEventDay,
        sourceBasis: candidate.sourceBasis,
        priorityScore: candidate.priorityScore,
        priorityRationale: candidate.priorityRationale,
        alertEligible,
        checkedSources: mergedCheckedSources,
        lastCheckedAt: now,
        ...(candidate.proposedState === 'awaiting_record'
          ? { nextCheckAt: computedNextCheckAt }
          : candidate.proposedState === 'outcome_verified' ||
              candidate.proposedState === 'withdrawn' ||
              candidate.proposedState === 'in_committee' ||
              candidate.proposedState === 'record_missing'
            ? { nextCheckAt: undefined }
            : {}),
        trackerSlugs: mergedTrackers,
        legacyReceiptSlugs: mergedLegacySlugs,
        harnessVersion: candidate.harnessVersion,
        updatedAt: now,
        searchText,
      })
    }

    const eventId = await ctx.db.insert('v3MatterEvents', {
      matterId,
      matterKey: candidate.matterKey,
      eventKind: candidate.eventKind,
      eventDay: candidate.eventDay,
      headline: candidate.title,
      plainSummary: candidate.plainSummary,
      evidenceDocIds: uniqueDocIds,
      citations: evaluation.verifiedCitations,
      visualBlocks: candidate.visualBlocks,
      sourceBasis: candidate.sourceBasis,
      writerModel: candidate.writerModel,
      writerProvider: candidate.writerProvider,
      reviewerModel: chosenAttestation.reviewerModel,
      reviewerProvider: chosenAttestation.reviewerProvider,
      payloadHash,
      evidenceHash,
      reviewAttestationId: chosenAttestation._id,
      harnessVersion: candidate.harnessVersion,
      publishedAt: now,
      ...(replacesEventId === undefined ? {} : { replacesEventId }),
      ...(correctionReason === undefined ? {} : { correctionReason }),
    })

    await ctx.db.patch('v3Matters', matterId, {
      latestEventId: eventId,
    })

    let correctionId: Id<'v3Corrections'> | undefined
    if (replacesEventId !== undefined) {
      correctionId = await ctx.db.insert('v3Corrections', {
        matterId,
        matterKey: candidate.matterKey,
        previousEventId: replacesEventId,
        newEventId: eventId,
        kind: 'video_to_minutes',
        summary:
          correctionReason ??
          'Official minutes superseded meeting video outcome.',
        createdAt: now,
      })
    }

    // Record old slug redirect if an existing matter's slug changed
    const slugsToRedirect = new Set<string>(candidate.legacyReceiptSlugs ?? [])
    if (existingMatter !== null && existingMatter.slug !== targetSlug) {
      slugsToRedirect.add(existingMatter.slug)
      // Update any existing redirects owned by this matter to point to the new slug
      const ownRedirects = await ctx.db
        .query('v3LegacyRedirects')
        .withIndex('by_matterKey', (q) =>
          q.eq('matterKey', candidate.matterKey),
        )
        .take(50)
      for (const redirect of ownRedirects) {
        if (redirect.matterSlug !== targetSlug) {
          await ctx.db.patch('v3LegacyRedirects', redirect._id, {
            matterSlug: targetSlug,
          })
        }
      }
    }

    // Upsert legacy redirects for O(1) resolution — NEVER overwrite another matter's redirect
    for (const legacySlug of slugsToRedirect) {
      const existingRedirect = await ctx.db
        .query('v3LegacyRedirects')
        .withIndex('by_legacySlug', (q) => q.eq('legacySlug', legacySlug))
        .unique()
      if (existingRedirect === null) {
        await ctx.db.insert('v3LegacyRedirects', {
          legacySlug,
          matterSlug: targetSlug,
          matterKey: candidate.matterKey,
          createdAt: now,
        })
      } else if (existingRedirect.matterKey === candidate.matterKey) {
        await ctx.db.patch('v3LegacyRedirects', existingRedirect._id, {
          matterSlug: targetSlug,
        })
      }
    }

    // Upsert Louisiana Public Records Request draft if provided
    if (candidate.publicRecordsDraft !== undefined) {
      const existingDraft = await ctx.db
        .query('v3PublicRecordsDrafts')
        .withIndex('by_matterKey', (q) => q.eq('matterKey', candidate.matterKey))
        .unique()
      if (existingDraft === null) {
        await ctx.db.insert('v3PublicRecordsDrafts', {
          matterId,
          matterKey: candidate.matterKey,
          bodySlug: candidate.bodySlug,
          recipientName: candidate.publicRecordsDraft.recipientName,
          subject: candidate.publicRecordsDraft.subject,
          bodyText: candidate.publicRecordsDraft.bodyText,
          status: 'draft',
          createdAt: now,
          updatedAt: now,
        })
      } else {
        await ctx.db.patch('v3PublicRecordsDrafts', existingDraft._id, {
          matterId,
          bodySlug: candidate.bodySlug,
          recipientName: candidate.publicRecordsDraft.recipientName,
          subject: candidate.publicRecordsDraft.subject,
          bodyText: candidate.publicRecordsDraft.bodyText,
          updatedAt: now,
        })
      }
    }

    await ctx.db.insert('v3GateLogs', {
      matterKey: candidate.matterKey,
      payloadHash,
      outcome: 'accepted',
      reasons: [],
      writerModel: candidate.writerModel,
      reviewerModel: chosenAttestation.reviewerModel,
      harnessVersion: candidate.harnessVersion,
      createdAt: now,
    })

    return {
      accepted: true as const,
      reasons: [],
      payloadHash,
      evidenceHash,
      matterId,
      eventId,
      ...(correctionId === undefined ? {} : { correctionId }),
    }
  },
})
