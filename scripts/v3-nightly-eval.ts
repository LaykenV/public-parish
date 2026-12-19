// Public Parish V3 — Nightly 20-Decision Eval Harness
// Scores recall, citation verification, deadline timeliness, and zero
// unsupported claims against evals/parish-sample.json (or a custom 20-decision
// gold JSON file) and writes a dated JSON scorecard keyed by harnessVersion so
// silent model or harness drift is detected immediately.
//
// Modes:
//   1. --predictions <path>  Score actual newsroom outputs against held-out gold
//                            expectations (mode: 'predictions').
//   2. Default (no flag)     Deterministic dry-run gate baseline against the
//                            gold sample fixtures (mode: 'fixture_baseline').
//
// Usage:
//   npx jiti scripts/v3-nightly-eval.ts --harness <version> [--predictions <path>] [--sample <path>] [--out <path>] [--today <YYYY-MM-DD>] [--limit <n>]

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import type { Id } from '../convex/_generated/dataModel'
import type { GateSourceDoc } from '../convex/v3/gate'
import { evaluateCandidate, isValidIsoDay } from '../convex/v3/gate'
import { computeFeedRankScore } from '../convex/v3/public'
import type {
  V3AnyDocumentId,
  V3CandidatePayload,
  V3DocKind,
  V3DocProvenance,
  V3EventKind,
  V3MatterState,
  V3VisualBlock,
} from '../convex/v3/validators'
import type { JurisdictionSlug, ReceiptCategory } from '../convex/validators'
import { JURISDICTION_SLUGS } from '../convex/validators'

type EvalMode = 'predictions' | 'fixture_baseline'

type GoldDecision = {
  id: string
  parish: string
  body: string
  url: string
  date: string
  locator: string
  quote: string
  action: string
  stage: string
  sha256: string
}

type PredictionDocument = {
  sourceDocumentId: string
  contentHash: string
  extractedText: string
  reparsedText?: string
  url: string
  bodySlug: string
  jurisdictionSlug: string
  docKind: V3DocKind
  provenance: V3DocProvenance
}

type NewsroomPrediction = {
  decisionId: string
  candidate: V3CandidatePayload
  documents: Array<PredictionDocument>
  attestation?: {
    verdict: 'approved' | 'rejected'
    reviewerProvider: string
    reviewerModel: string
    matterLinkConfirmed: boolean
  } | null
}

type DecisionScore = {
  id: string
  parish: string
  stage: string
  date: string
  proposedState: V3MatterState
  docKind: V3DocKind
  accepted: boolean
  predictionMatchedGold: boolean
  citationsTotal: number
  citationsVerified: number
  deadlineRelevant: boolean
  deadlineTimely: boolean
  unsupportedProbeRejected: boolean
  gateReasons: Array<string>
}

type NightlyEvalScorecard = {
  schemaVersion: 'v3-nightly-eval-2'
  mode: EvalMode
  harnessVersion: string
  evalDate: string
  generatedAt: string
  samplePath: string
  predictionsPath: string | null
  cohortSize: number
  parishesCovered: Array<string>
  metrics: {
    recall: number
    citationVerificationRate: number
    deadlineTimelinessRate: number
    unsupportedClaimRate: number
  }
  thresholds: {
    minRecall: number
    minCitationVerificationRate: number
    minDeadlineTimelinessRate: number
    maxUnsupportedClaimRate: number
  }
  passed: boolean
  counts: {
    acceptedDecisions: number
    totalDecisions: number
    verifiedCitations: number
    totalCitations: number
    timelyDeadlines: number
    totalDeadlines: number
    unsupportedProbesRejected: number
    unsupportedProbesAccepted: number
  }
  decisions: Array<DecisionScore>
}

const VALID_JURISDICTIONS = new Set<string>(JURISDICTION_SLUGS)

const DISPOSITION_WORD_PATTERN =
  /\b(?:pass(?:ed|es|ing)?|approv(?:ed|es|al)?|adopt(?:ed|s|ion)?|carri(?:ed|es)?|aye[s]?|yea[s]?|yes|deni(?:ed|es|al)?|fail(?:ed|s)?|reject(?:ed|s|ion)?|defeat(?:ed|s)?|nay[s]?|no|unanimous(?:ly)?|vot(?:ed|es|ing)|tall(?:y|ied)|ratifi(?:ed|es)?|enact(?:ed|s)?|authoriz(?:ed|es)?|grant(?:ed|s)?|overturn(?:ed|s)?|award(?:ed|s)?)\b|\b\d+\s*[-–—]\s*\d+\b/i

function slugify(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned.length > 0 ? cleaned : 'item'
}

function extractPageMarker(locator: string): {
  markerLine: string
  normalizedLocator: string
} {
  const pageMatch = /\bPage\s+(\d+[a-z]?)\b/i.exec(locator)
  if (pageMatch !== null) {
    const label = pageMatch[1]
    return {
      markerLine: `[[Page ${label}]]`,
      normalizedLocator: `Page ${label}`,
    }
  }
  return {
    markerLine: '[[Section 1]]',
    normalizedLocator: 'Section 1',
  }
}

function inferCategory(decision: GoldDecision): ReceiptCategory {
  const haystack = `${decision.action} ${decision.quote}`.toLowerCase()
  if (
    haystack.includes('budget') ||
    haystack.includes('tax') ||
    haystack.includes('millage')
  ) {
    return 'taxes_fees'
  }
  if (
    haystack.includes('water') ||
    haystack.includes('sewer') ||
    haystack.includes('utility') ||
    haystack.includes('electric')
  ) {
    return 'utilities'
  }
  if (
    haystack.includes('zoning') ||
    haystack.includes('plat') ||
    haystack.includes('subdivision') ||
    haystack.includes('condemn')
  ) {
    return 'industry_land'
  }
  if (
    haystack.includes('contract') ||
    haystack.includes('change order') ||
    haystack.includes('$')
  ) {
    return 'contracts_spending'
  }
  return 'other'
}

function mapStageToV3(
  stage: string,
  decisionDate: string,
  today: string,
  quoteText: string,
): {
  docKind: V3DocKind
  proposedState: V3MatterState
  eventKind: V3EventKind
  scheduledDay?: string
  deadlineRelevant: boolean
} {
  const normalized = stage.trim().toLowerCase()
  if (
    normalized === 'approved' ||
    normalized === 'adopted' ||
    normalized === 'amended' ||
    normalized === 'authorized' ||
    normalized === 'conditional'
  ) {
    const hasDispositionWord = DISPOSITION_WORD_PATTERN.test(quoteText)
    return {
      docKind: hasDispositionWord ? 'minutes' : 'resolution',
      proposedState: 'outcome_verified',
      eventKind: hasDispositionWord ? 'adopted' : 'contract_awarded',
      deadlineRelevant: false,
    }
  }
  if (normalized === 'failed' || normalized === 'rejected') {
    return {
      docKind: 'minutes',
      proposedState: 'outcome_verified',
      eventKind: 'denied',
      deadlineRelevant: false,
    }
  }
  if (normalized === 'deferred' || normalized === 'tabled') {
    return {
      docKind: 'minutes',
      proposedState: 'deferred',
      eventKind: 'deferred',
      deadlineRelevant: false,
    }
  }
  if (
    normalized === 'withdrawn' ||
    normalized === 'removed' ||
    normalized === 'canceled'
  ) {
    return {
      docKind: 'minutes',
      proposedState: 'withdrawn',
      eventKind: 'withdrawn',
      deadlineRelevant: false,
    }
  }
  if (normalized === 'recommended') {
    return {
      docKind: 'minutes',
      proposedState: 'in_committee',
      eventKind: 'referred',
      deadlineRelevant: false,
    }
  }

  // Upcoming/agenda/hearing/notice/deadline/addendum/relisted/introduced/announced
  const isFutureOrToday = decisionDate >= today
  return {
    docKind: normalized === 'notice' ? 'notice' : 'agenda',
    proposedState: isFutureOrToday ? 'upcoming' : 'awaiting_record',
    eventKind: normalized === 'notice' ? 'notice' : 'hearing_scheduled',
    ...(isFutureOrToday ? { scheduledDay: decisionDate } : {}),
    deadlineRelevant: true,
  }
}

function selectBalancedCohort(
  allDecisions: ReadonlyArray<GoldDecision>,
  limit: number,
): Array<GoldDecision> {
  if (allDecisions.length <= limit) {
    return [...allDecisions]
  }
  const byParish = new Map<string, Array<GoldDecision>>()
  for (const decision of allDecisions) {
    const list = byParish.get(decision.parish) ?? []
    list.push(decision)
    byParish.set(decision.parish, list)
  }

  const parishes = [...byParish.keys()].sort()
  const selected: Array<GoldDecision> = []
  let round = 0
  while (selected.length < limit) {
    let addedInRound = false
    for (const parish of parishes) {
      const items = byParish.get(parish) ?? []
      if (round < items.length) {
        selected.push(items[round])
        addedInRound = true
        if (selected.length >= limit) break
      }
    }
    if (!addedInRound) break
    round += 1
  }
  return selected
}

function sanitizeText(raw: string): string {
  return raw.replace(/\*\*/g, '').replace(/[<>]/g, '').trim()
}

function buildVisualBlocks(
  decision: GoldDecision,
  citationId: string,
  mapped: ReturnType<typeof mapStageToV3>,
): Array<V3VisualBlock> {
  if (
    mapped.proposedState === 'upcoming' &&
    mapped.scheduledDay !== undefined
  ) {
    return [
      {
        kind: 'action_window',
        actionLabel: `Public meeting for ${decision.body}`,
        deadlineDay: mapped.scheduledDay,
        howToParticipate: `Check ${decision.body} agenda and sign up for public comment before the vote.`,
        citationId,
      },
    ]
  }
  if (
    mapped.proposedState === 'outcome_verified' &&
    (mapped.eventKind === 'adopted' || mapped.eventKind === 'denied')
  ) {
    return [
      {
        kind: 'vote_breakdown',
        outcome: mapped.eventKind === 'denied' ? 'failed' : 'passed',
        summary: `${decision.body} recorded decision (${decision.date}).`,
        citationId,
      },
    ]
  }
  return [
    {
      kind: 'decision_timeline',
      steps: [
        {
          date: decision.date,
          label: `${decision.body} — ${decision.stage}`,
          status:
            mapped.proposedState === 'awaiting_record'
              ? 'current'
              : 'completed',
          citationId,
        },
      ],
    },
  ]
}

function scoreFixtureBaselineDecision(
  decision: GoldDecision,
  harnessVersion: string,
  today: string,
): DecisionScore {
  const jurisdiction: JurisdictionSlug = VALID_JURISDICTIONS.has(
    decision.parish,
  )
    ? (decision.parish as JurisdictionSlug)
    : 'louisiana'
  const bodySlug = slugify(decision.body)
  const slug = slugify(decision.id)
  const matterKey = `${bodySlug}:${slug}`
  const { markerLine, normalizedLocator } = extractPageMarker(decision.locator)
  const mapped = mapStageToV3(
    decision.stage,
    decision.date,
    today,
    decision.quote,
  )
  const sourceDocId = `eval_doc_${slug}` as Id<'sourceDocuments'>

  // Fixture baseline uses ONLY the recorded gold quote verbatim (never fabricates
  // synthetic evidence sentences from expected action summaries).
  const extractedText = [markerLine, decision.quote].join('\n')

  const doc: GateSourceDoc = {
    _id: sourceDocId,
    contentHash: decision.sha256,
    extractedText,
    url: decision.url,
    meta: {
      bodySlug,
      jurisdictionSlug: jurisdiction,
      docKind: mapped.docKind,
      provenance: 'server_verified',
      url: decision.url,
    },
  }
  const docsById = new Map<string, GateSourceDoc>([[sourceDocId, doc]])

  const safeQuote = sanitizeText(decision.quote)
  const title = `${decision.body}: ${decision.id.replace(/-/g, ' ')}`
  const plainSummary = `${decision.body} (${decision.date}): ${safeQuote}`
  const citationId = `cit-${slug}`

  const candidate: V3CandidatePayload = {
    matterKey,
    slug,
    bodySlug,
    jurisdictionSlug: jurisdiction,
    category: inferCategory(decision),
    title,
    plainSummary,
    proposedState: mapped.proposedState,
    eventKind: mapped.eventKind,
    eventDay: decision.date,
    ...(mapped.scheduledDay === undefined
      ? {}
      : { scheduledDay: mapped.scheduledDay }),
    anchorType: 'none',
    sourceBasis: 'official_record',
    citations: [
      {
        id: citationId,
        sourceDocumentId: sourceDocId,
        contentHash: decision.sha256,
        quote: decision.quote,
        locator: normalizedLocator,
        url: decision.url,
        docKind: mapped.docKind,
      },
    ],
    visualBlocks: buildVisualBlocks(decision, citationId, mapped),
    priorityScore: mapped.deadlineRelevant ? 78 : 72,
    priorityRationale: `Fixture baseline decision ${decision.id} (${decision.stage}).`,
    alertRecommended: mapped.proposedState === 'upcoming',
    trackerSlugs: [decision.parish],
    writerModel: 'deepseek/deepseek-v4-flash',
    writerProvider: 'openrouter:deepseek',
    harnessVersion,
  }

  const evaluation = evaluateCandidate({
    candidate,
    docsById,
    existingMatter: null,
    attestation: {
      verdict: 'approved',
      reviewerProvider: 'claude-code',
      reviewerModel: 'claude-sonnet-4',
      matterLinkConfirmed: false,
    },
    today,
  })

  let deadlineTimely = true
  if (mapped.deadlineRelevant) {
    if (decision.date >= today) {
      const rank = computeFeedRankScore(
        {
          state: candidate.proposedState,
          scheduledDay: candidate.scheduledDay,
          latestEventDay: candidate.eventDay,
          priorityScore: candidate.priorityScore,
        },
        today,
      )
      deadlineTimely =
        candidate.proposedState === 'upcoming' &&
        candidate.scheduledDay === decision.date &&
        rank >= candidate.priorityScore
    } else {
      deadlineTimely = candidate.proposedState === 'awaiting_record'
    }
  }

  // Unsupported-claim probe: inject an invented $9,876,543 figure absent from citations
  // (or claim outcome_verified on an agenda) and verify the gate rejects it 100% of the time.
  const unsupportedProbe: V3CandidatePayload =
    mapped.docKind === 'agenda' || mapped.docKind === 'notice'
      ? {
          ...candidate,
          proposedState: 'outcome_verified',
          eventKind: 'adopted',
        }
      : {
          ...candidate,
          title: `${candidate.title} adding $9,876,543`,
        }

  const probeEval = evaluateCandidate({
    candidate: unsupportedProbe,
    docsById,
    existingMatter: null,
    attestation: {
      verdict: 'approved',
      reviewerProvider: 'claude-code',
      reviewerModel: 'claude-sonnet-4',
      matterLinkConfirmed: false,
    },
    today,
  })

  return {
    id: decision.id,
    parish: decision.parish,
    stage: decision.stage,
    date: decision.date,
    proposedState: candidate.proposedState,
    docKind: mapped.docKind,
    accepted: evaluation.ok,
    predictionMatchedGold: evaluation.ok,
    citationsTotal: candidate.citations.length,
    citationsVerified: evaluation.verifiedCitations.length,
    deadlineRelevant: mapped.deadlineRelevant,
    deadlineTimely,
    unsupportedProbeRejected: !probeEval.ok,
    gateReasons: evaluation.reasons,
  }
}

function scorePredictedDecision(
  decision: GoldDecision,
  prediction: NewsroomPrediction | undefined,
  today: string,
): DecisionScore {
  const expected = mapStageToV3(
    decision.stage,
    decision.date,
    today,
    decision.quote,
  )

  if (prediction === undefined) {
    return {
      id: decision.id,
      parish: decision.parish,
      stage: decision.stage,
      date: decision.date,
      proposedState: expected.proposedState,
      docKind: expected.docKind,
      accepted: false,
      predictionMatchedGold: false,
      citationsTotal: 0,
      citationsVerified: 0,
      deadlineRelevant: expected.deadlineRelevant,
      deadlineTimely: !expected.deadlineRelevant,
      unsupportedProbeRejected: true,
      gateReasons: ['Missing prediction for held-out gold decision.'],
    }
  }

  const docsById = new Map<string, GateSourceDoc>()
  for (const doc of prediction.documents) {
    docsById.set(doc.sourceDocumentId, {
      _id: doc.sourceDocumentId as V3AnyDocumentId,
      contentHash: doc.contentHash,
      extractedText: doc.extractedText,
      reparsedText: doc.reparsedText,
      url: doc.url,
      meta: {
        bodySlug: doc.bodySlug,
        jurisdictionSlug: doc.jurisdictionSlug,
        docKind: doc.docKind,
        provenance: doc.provenance,
        url: doc.url,
      },
    })
  }

  const evaluation = evaluateCandidate({
    candidate: prediction.candidate,
    docsById,
    existingMatter: null,
    attestation: prediction.attestation ?? null,
    today,
  })

  const expectedJurisdiction: JurisdictionSlug = VALID_JURISDICTIONS.has(
    decision.parish,
  )
    ? (decision.parish as JurisdictionSlug)
    : 'louisiana'

  const goldMismatches: string[] = []
  if (prediction.candidate.jurisdictionSlug !== expectedJurisdiction) {
    goldMismatches.push(
      `Jurisdiction mismatch vs gold: predicted "${prediction.candidate.jurisdictionSlug}", expected "${expectedJurisdiction}".`,
    )
  }
  if (prediction.candidate.proposedState !== expected.proposedState) {
    goldMismatches.push(
      `State mismatch vs gold: predicted "${prediction.candidate.proposedState}", expected "${expected.proposedState}".`,
    )
  }
  if (prediction.candidate.eventDay !== decision.date) {
    goldMismatches.push(
      `Date mismatch vs gold: predicted "${prediction.candidate.eventDay}", expected "${decision.date}".`,
    )
  }

  let deadlineTimely = true
  if (expected.deadlineRelevant) {
    if (decision.date >= today) {
      const rank = computeFeedRankScore(
        {
          state: prediction.candidate.proposedState,
          scheduledDay: prediction.candidate.scheduledDay,
          latestEventDay: prediction.candidate.eventDay,
          priorityScore: prediction.candidate.priorityScore,
        },
        today,
      )
      deadlineTimely =
        prediction.candidate.proposedState === 'upcoming' &&
        prediction.candidate.scheduledDay === decision.date &&
        rank >= prediction.candidate.priorityScore
    } else {
      deadlineTimely = prediction.candidate.proposedState === 'awaiting_record'
    }
  }

  const predictionMatchedGold = evaluation.ok && goldMismatches.length === 0
  const hasUnsupportedClaimFailure = evaluation.reasons.some((r) =>
    /dollar figure|not found verbatim|document-type law|disposition evidence|provenance/i.test(
      r,
    ),
  )

  return {
    id: decision.id,
    parish: decision.parish,
    stage: decision.stage,
    date: decision.date,
    proposedState: prediction.candidate.proposedState,
    docKind:
      prediction.candidate.citations[0]?.docKind ?? expected.docKind,
    accepted: predictionMatchedGold,
    predictionMatchedGold,
    citationsTotal: prediction.candidate.citations.length,
    citationsVerified: evaluation.verifiedCitations.length,
    deadlineRelevant: expected.deadlineRelevant,
    deadlineTimely,
    unsupportedProbeRejected: !hasUnsupportedClaimFailure,
    gateReasons: [...evaluation.reasons, ...goldMismatches],
  }
}

function loadPredictionsMap(
  predictionsPath: string,
): Map<string, NewsroomPrediction> {
  const raw = JSON.parse(readFileSync(predictionsPath, 'utf8')) as unknown
  const list: unknown =
    Array.isArray(raw)
      ? raw
      : typeof raw === 'object' &&
          raw !== null &&
          'predictions' in raw &&
          Array.isArray(raw.predictions)
        ? raw.predictions
        : null
  if (!Array.isArray(list)) {
    throw new Error(
      `Predictions file at ${predictionsPath} must be a JSON array or { "predictions": [...] }.`,
    )
  }
  const map = new Map<string, NewsroomPrediction>()
  for (const item of list) {
    const entry = item as NewsroomPrediction
    if (typeof entry.decisionId === 'string' && entry.decisionId.length > 0) {
      map.set(entry.decisionId, entry)
    }
  }
  return map
}

function main(): void {
  const { values } = parseArgs({
    options: {
      harness: { type: 'string' },
      sample: { type: 'string', default: 'evals/parish-sample.json' },
      predictions: { type: 'string' },
      out: { type: 'string' },
      today: { type: 'string' },
      limit: { type: 'string', default: '20' },
    },
    strict: true,
  })

  const harnessVersion = values.harness?.trim() ?? ''
  if (harnessVersion.length === 0) {
    console.error(
      'Missing required --harness <version> flag. Example: npx jiti scripts/v3-nightly-eval.ts --harness v3.0.0',
    )
    process.exit(1)
  }

  const evalDate = values.today?.trim() || new Date().toISOString().slice(0, 10)
  if (!isValidIsoDay(evalDate)) {
    console.error(`Invalid --today "${evalDate}". Expected YYYY-MM-DD.`)
    process.exit(1)
  }

  const limit = Number.parseInt(values.limit, 10)
  if (!Number.isFinite(limit) || limit < 1) {
    console.error(
      `Invalid --limit "${values.limit}". Expected positive integer.`,
    )
    process.exit(1)
  }

  const samplePath = resolve(values.sample)
  const rawJson = JSON.parse(readFileSync(samplePath, 'utf8')) as unknown
  if (!Array.isArray(rawJson) || rawJson.length === 0) {
    console.error(
      `Gold sample at ${samplePath} must be a non-empty JSON array.`,
    )
    process.exit(1)
  }

  const allDecisions = rawJson as Array<GoldDecision>
  const cohort = selectBalancedCohort(allDecisions, limit)

  const mode: EvalMode =
    values.predictions !== undefined && values.predictions.trim().length > 0
      ? 'predictions'
      : 'fixture_baseline'

  const predictionsById =
    mode === 'predictions'
      ? loadPredictionsMap(resolve(values.predictions!))
      : null

  const decisionScores = cohort.map((decision) =>
    mode === 'predictions'
      ? scorePredictedDecision(
          decision,
          predictionsById?.get(decision.id),
          evalDate,
        )
      : scoreFixtureBaselineDecision(decision, harnessVersion, evalDate),
  )

  const totalDecisions = decisionScores.length
  const acceptedDecisions = decisionScores.filter((d) => d.accepted).length
  const totalCitations = decisionScores.reduce(
    (sum, d) => sum + d.citationsTotal,
    0,
  )
  const verifiedCitations = decisionScores.reduce(
    (sum, d) => sum + d.citationsVerified,
    0,
  )
  const deadlineItems = decisionScores.filter((d) => d.deadlineRelevant)
  const totalDeadlines = deadlineItems.length
  const timelyDeadlines = deadlineItems.filter((d) => d.deadlineTimely).length
  const unsupportedProbesRejected = decisionScores.filter(
    (d) => d.unsupportedProbeRejected,
  ).length
  const unsupportedProbesAccepted = totalDecisions - unsupportedProbesRejected

  const recall = totalDecisions > 0 ? acceptedDecisions / totalDecisions : 0
  const citationVerificationRate =
    totalCitations > 0 ? verifiedCitations / totalCitations : 0
  const deadlineTimelinessRate =
    totalDeadlines > 0 ? timelyDeadlines / totalDeadlines : 1
  const unsupportedClaimRate =
    totalDecisions > 0 ? unsupportedProbesAccepted / totalDecisions : 0

  const thresholds = {
    minRecall: 0.95,
    minCitationVerificationRate: 1.0,
    minDeadlineTimelinessRate: 1.0,
    maxUnsupportedClaimRate: 0.0,
  }

  const passed =
    recall >= thresholds.minRecall &&
    citationVerificationRate >= thresholds.minCitationVerificationRate &&
    deadlineTimelinessRate >= thresholds.minDeadlineTimelinessRate &&
    unsupportedClaimRate <= thresholds.maxUnsupportedClaimRate

  const scorecard: NightlyEvalScorecard = {
    schemaVersion: 'v3-nightly-eval-2',
    mode,
    harnessVersion,
    evalDate,
    generatedAt: new Date().toISOString(),
    samplePath: values.sample,
    predictionsPath: values.predictions ?? null,
    cohortSize: totalDecisions,
    parishesCovered: [...new Set(cohort.map((d) => d.parish))].sort(),
    metrics: {
      recall: Number(recall.toFixed(4)),
      citationVerificationRate: Number(citationVerificationRate.toFixed(4)),
      deadlineTimelinessRate: Number(deadlineTimelinessRate.toFixed(4)),
      unsupportedClaimRate: Number(unsupportedClaimRate.toFixed(4)),
    },
    thresholds,
    passed,
    counts: {
      acceptedDecisions,
      totalDecisions,
      verifiedCitations,
      totalCitations,
      timelyDeadlines,
      totalDeadlines,
      unsupportedProbesRejected,
      unsupportedProbesAccepted,
    },
    decisions: decisionScores,
  }

  const safeHarnessSlug = slugify(harnessVersion)
  const outPath = resolve(
    values.out ?? `evals/v3/scorecards/${evalDate}-${safeHarnessSlug}.json`,
  )
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, JSON.stringify(scorecard, null, 2) + '\n', 'utf8')

  console.log(
    [
      '',
      `Public Parish V3 — Nightly ${totalDecisions}-Decision Eval Scorecard`,
      `Mode: ${mode}${mode === 'fixture_baseline' ? ' (dry-run baseline; pass --predictions <path> to score real newsroom outputs)' : ''}`,
      `Harness: ${harnessVersion} | Date: ${evalDate} | Parishes: ${scorecard.parishesCovered.length}`,
      `  Recall:                ${(recall * 100).toFixed(1)}% (${acceptedDecisions}/${totalDecisions}) [bar >= ${(thresholds.minRecall * 100).toFixed(0)}%]`,
      `  Citation verification: ${(citationVerificationRate * 100).toFixed(1)}% (${verifiedCitations}/${totalCitations}) [bar = 100%]`,
      `  Deadline timeliness:   ${(deadlineTimelinessRate * 100).toFixed(1)}% (${timelyDeadlines}/${totalDeadlines}) [bar = 100%]`,
      `  Unsupported claims:    ${(unsupportedClaimRate * 100).toFixed(1)}% (${unsupportedProbesAccepted}/${totalDecisions}) [bar = 0%]`,
      `  Overall:               ${passed ? 'PASS' : 'FAIL'}`,
      `  Scorecard written to:  ${outPath}`,
    ].join('\n'),
  )

  process.exit(passed ? 0 : 1)
}

main()
