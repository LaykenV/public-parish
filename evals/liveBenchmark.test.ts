// @vitest-environment node
// Live Pareto benchmark runner across non-GPT models and v1 vs v2 prompts.
// Skipped during normal `npm run test` so CI and local tests stay offline/free.
//
// Run with:
//   RUN_LIVE_EVAL=1 npx vitest run evals/liveBenchmark.test.ts
//
// Reads API keys from process.env (e.g. exported or in .env.local):
//   GEMINI_API_KEY      -> gemini-decision-1, gemini-4-hydrogen, gemini-4-neon
//   META_API_KEY        -> muse-ember-1.1 (direct Meta Model API)
//   OPENROUTER_API_KEY  -> muse-ember-1.1 (fallback if META_API_KEY unset)
//   SUBQ_API_KEY        -> subq-savant-1.4 (Subquadratic API)

import { describe, expect, it } from 'vitest'

import { toStrictJsonSchema } from '../convex/ai/jsonSchema'
import { civicContextText, civicNotesFor } from '../convex/civicContext'
import {
  buildExtractionMessages,
  EXTRACTION_JSON_SCHEMA,
} from '../convex/receipts/extractionPrompt'
import type { ExtractionResult } from '../convex/receipts/extractionPrompt'
import {
  buildReviewMessages,
  REVIEW_JSON_SCHEMA,
} from '../convex/receipts/reviewPrompt'
import type { ReviewResult } from '../convex/receipts/reviewPrompt'
import { draftStatements } from '../convex/receipts/statements'
import {
  checkDraft,
  checkReview,
  normalizeDraft,
} from '../convex/receipts/validation'
import { v } from 'convex/values'
import { GOLDEN_SET } from './goldenSet'
import {
  buildV2ExtractionMessages,
  V2_RECORD_ASK_SYSTEM_PROMPT,
} from './prompts'
import {
  callGeminiDecision,
  callOpenAiCompatChat,
  scoreAsk,
  scoreGate,
  scoreReceipt,
} from './scoring'
import type { EvalModelId } from './scoring'

const envMap: Record<string, string | undefined> =
  (
    globalThis as {
      process?: { env?: Record<string, string | undefined> }
    }
  ).process?.env ?? {}

const RUN_LIVE = envMap.RUN_LIVE_EVAL === '1'

const recordAskValidator = v.object({
  answer: v.string(),
  covered: v.boolean(),
  quotes: v.array(v.string()),
})

const RECORD_ASK_JSON_SCHEMA = toStrictJsonSchema(recordAskValidator, {
  provider: 'google',
  arrays: { quotes: { maxItems: 3 } },
  descriptions: {
    answer:
      'Direct plain-English answer with concrete details, under 180 words.',
    covered:
      'true when the receipt, record, or Louisiana civic background answers or bears on the question.',
    quotes:
      '1 to 3 short passages copied character for character from the RECORD.',
  },
})

type ChatTarget = {
  label: string
  modelId: EvalModelId
  wireModel: string
  endpointUrl: string
  apiKey: string
}

function activeChatTargets(): Array<ChatTarget> {
  const targets: Array<ChatTarget> = []
  if (envMap.GEMINI_API_KEY) {
    const endpointUrl =
      'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
    targets.push(
      {
        label: 'gemini-4-hydrogen (direct)',
        modelId: 'gemini-4-hydrogen',
        wireModel: 'gemini-4-hydrogen',
        endpointUrl,
        apiKey: envMap.GEMINI_API_KEY,
      },
      {
        label: 'gemini-4-neon (direct)',
        modelId: 'gemini-4-neon',
        wireModel: 'gemini-4-neon',
        endpointUrl,
        apiKey: envMap.GEMINI_API_KEY,
      },
    )
  }
  if (envMap.META_API_KEY) {
    targets.push({
      label: 'muse-ember-1.1 (Meta)',
      modelId: 'muse-ember-1.1',
      wireModel: 'muse-ember-1.1',
      endpointUrl:
        envMap.META_API_BASE_URL ??
        'https://api.llama.com/compat/v1/chat/completions',
      apiKey: envMap.META_API_KEY,
    })
  } else if (envMap.OPENROUTER_API_KEY) {
    targets.push({
      label: 'muse-ember-1.1 (OpenRouter)',
      modelId: 'muse-ember-1.1',
      wireModel: envMap.MUSE_OPENROUTER_MODEL ?? 'meta/muse-ember-1.1',
      endpointUrl: 'https://openrouter.ai/api/v1/chat/completions',
      apiKey: envMap.OPENROUTER_API_KEY,
    })
  }
  if (envMap.SUBQ_API_KEY) {
    targets.push({
      label: 'subq-savant-1.4 (SubQ)',
      modelId: 'subq-savant-1.4',
      wireModel: envMap.SUBQ_SAVANT_MODEL ?? 'subquadratic/subq-savant-1.4',
      endpointUrl: 'https://api.subq.ai/v1/chat/completions',
      apiKey: envMap.SUBQ_API_KEY,
    })
  }
  return targets
}

describe.skipIf(!RUN_LIVE)('live Pareto benchmark', () => {
  it('evaluates gemini-decision-1 triage gate across all 6 golden documents', async () => {
    const apiKey = envMap.GEMINI_API_KEY
    if (!apiKey) {
      console.log('Skipping decision gate eval: GEMINI_API_KEY not set.')
      return
    }
    const rows: Array<Record<string, unknown>> = []
    let falseNegatives = 0
    let totalCost = 0
    for (const doc of GOLDEN_SET) {
      const result = await callGeminiDecision(apiKey, doc)
      const scored = scoreGate(result.lane, doc)
      if (scored.falseNegative) falseNegatives += 1
      totalCost += result.costUsd
      rows.push({
        doc: doc.id,
        expected: doc.expectedLane,
        predicted: result.lane,
        match: scored.exactMatch,
        pImpact: result.hasConsequentialImpact,
        pRoutine: result.isRoutineOnly,
        impactScore: result.residentImpactScore,
        ms: result.latencyMs,
        usdPer1k: Number((result.costUsd * 1000).toFixed(4)),
      })
    }
    console.table(rows)
    console.log(
      `Decision gate avg $/1,000 docs: $${((totalCost / GOLDEN_SET.length) * 1000).toFixed(4)}`,
    )
    expect(falseNegatives).toBe(0)
  }, 60_000)

  it('benchmarks extraction (v1 vs v2 prompts) and Ask across active non-GPT models', async () => {
    const targets = activeChatTargets()
    if (targets.length === 0) {
      console.log(
        'Skipping chat eval: set GEMINI_API_KEY, META_API_KEY, OPENROUTER_API_KEY, or SUBQ_API_KEY.',
      )
      return
    }
    const receiptDocs = GOLDEN_SET.filter(
      (d) => d.referenceReceipt !== undefined,
    )
    const summaryRows: Array<Record<string, unknown>> = []

    for (const target of targets) {
      try {
        for (const promptVersion of ['v1', 'v2'] as const) {
          let passed = 0
          let styleTotal = 0
          let costTotal = 0
          let msTotal = 0
          const docResults = await Promise.all(
            receiptDocs.map(async (doc) => {
              const fence = 'evalfence'
              const input = {
                sourceName: doc.sourceName,
                jurisdictionSlug: doc.jurisdictionSlug,
                sourceCategory: doc.sourceCategory,
                title: doc.title,
                url: doc.url,
                publishedDate: doc.publishedDate,
                text: doc.text,
                textTruncated: false,
              }
              const messages =
                promptVersion === 'v1'
                  ? buildExtractionMessages(input, fence)
                  : buildV2ExtractionMessages(input, fence)
              const res = await callOpenAiCompatChat<ExtractionResult>({
                endpointUrl: target.endpointUrl,
                apiKey: target.apiKey,
                modelId: target.modelId,
                wireModel: target.wireModel,
                messages,
                schemaName: 'receipt_extraction',
                jsonSchema: EXTRACTION_JSON_SCHEMA,
                reasoningEffort: 'low',
                maxCompletionTokens: 16_000,
              })
              return { doc, res }
            }),
          )
          for (const { doc, res } of docResults) {
            costTotal += res.costUsd
            msTotal += res.latencyMs
            const first = res.parsed.receipts.at(0)
            if (first) {
              const scored = scoreReceipt(normalizeDraft(first), doc.text)
              if (scored.deterministicPass) passed += 1
              styleTotal += scored.styleScore
              console.log(
                `\n[${target.label} | ${promptVersion} | ${doc.id}] pass=${scored.deterministicPass} style=${scored.styleScore}% ms=${res.latencyMs} cost=$${res.costUsd.toFixed(5)}`,
              )
              console.log(`  Headline: ${first.headline}`)
              console.log(`  Summary:  ${first.plainEnglishSummary}`)
              for (const b of first.tldrBullets) console.log(`  - ${b}`)
              if (scored.problems.length > 0) {
                console.log(`  Problems: ${scored.problems.join(' | ')}`)
              }
            }
          }
          summaryRows.push({
            task: `extract_${promptVersion}`,
            model: target.label,
            passRate: `${passed}/${receiptDocs.length}`,
            avgStyle: `${Math.round(styleTotal / receiptDocs.length)}%`,
            avgMs: Math.round(msTotal / receiptDocs.length),
            usdPer1k: `$${((costTotal / receiptDocs.length) * 1000).toFixed(2)}`,
          })
        }

        // Ask benchmark (v2 direct-detail prompt)
        let askQuotesOk = 0
        let askStyleTotal = 0
        let askCostTotal = 0
        let askMsTotal = 0
        const askJobs = receiptDocs.flatMap((doc) =>
          (doc.askCases ?? []).map((askCase) => ({ doc, askCase })),
        )
        const askResults = await Promise.all(
          askJobs.map(async ({ doc, askCase }) => {
            const notes = civicNotesFor(askCase.question, {
              text: doc.text,
              categories: [askCase.category],
            })
            const sections: Array<[string, string]> = [
              ['QUESTION', askCase.question],
              ['RECEIPT', JSON.stringify(doc.referenceReceipt)],
              ['RECORD', doc.text],
              ...(notes.length > 0
                ? ([['CIVIC CONTEXT', civicContextText(notes)]] as Array<
                    [string, string]
                  >)
                : []),
            ]
            const fence = 'askfence'
            const res = await callOpenAiCompatChat<{
              answer: string
              covered: boolean
              quotes: Array<string>
            }>({
              endpointUrl: target.endpointUrl,
              apiKey: target.apiKey,
              modelId: target.modelId,
              wireModel: target.wireModel,
              messages: [
                { role: 'system', content: V2_RECORD_ASK_SYSTEM_PROMPT },
                {
                  role: 'user',
                  content: sections
                    .map(
                      ([name, body]) =>
                        `BEGIN ${name} ${fence}\n${body}\nEND ${name} ${fence}`,
                    )
                    .join('\n'),
                },
              ],
              schemaName: 'record_answer',
              jsonSchema: RECORD_ASK_JSON_SCHEMA,
              reasoningEffort: 'low',
              maxCompletionTokens: 6_000,
            })
            return { doc, askCase, res }
          }),
        )
        for (const { doc, askCase, res } of askResults) {
          askCostTotal += res.costUsd
          askMsTotal += res.latencyMs
          const scored = scoreAsk(res.parsed, doc.text)
          if (scored.quotesValid) askQuotesOk += 1
          askStyleTotal += scored.styleScore
          console.log(
            `\n[ASK | ${target.label} | ${askCase.id}] quotesOk=${scored.quotesValid} words=${scored.wordCount} style=${scored.styleScore}% ms=${res.latencyMs} cost=$${res.costUsd.toFixed(5)}`,
          )
          console.log(`  Answer: ${res.parsed.answer}`)
        }
        summaryRows.push({
          task: 'ask_v2',
          model: target.label,
          passRate: `${askQuotesOk}/${askJobs.length}`,
          avgStyle: `${Math.round(askStyleTotal / askJobs.length)}%`,
          avgMs: Math.round(askMsTotal / askJobs.length),
          usdPer1k: `$${((askCostTotal / askJobs.length) * 1000).toFixed(2)}`,
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        console.log(`\n[SKIPPED ${target.label}] ${message.slice(0, 260)}`)
        summaryRows.push({
          task: 'skipped',
          model: target.label,
          passRate: 'n/a',
          avgStyle: 'n/a',
          avgMs: 0,
          usdPer1k: message.slice(0, 60),
        })
      }
    }

    console.table(summaryRows)
    expect(summaryRows.length).toBeGreaterThan(0)
  }, 180_000)

  it('evaluates muse-ember-1.1 as cross-provider fact-check reviewer (clean pass + flaw catch)', async () => {
    const museTarget = activeChatTargets().find(
      (t) => t.modelId === 'muse-ember-1.1',
    )
    if (!museTarget) {
      console.log(
        'Skipping reviewer eval: muse-ember-1.1 target not configured.',
      )
      return
    }
    const receiptDocs = GOLDEN_SET.filter(
      (d) => d.referenceReceipt !== undefined,
    )
    const reviewRows: Array<Record<string, unknown>> = []

    for (const doc of receiptDocs) {
      const draft = doc.referenceReceipt!
      const statements = draftStatements(draft)
      const res = await callOpenAiCompatChat<ReviewResult>({
        endpointUrl: museTarget.endpointUrl,
        apiKey: museTarget.apiKey,
        modelId: museTarget.modelId,
        wireModel: museTarget.wireModel,
        messages: buildReviewMessages(
          doc.text,
          statements,
          'revfence',
          doc.title,
        ),
        schemaName: 'receipt_review',
        jsonSchema: REVIEW_JSON_SCHEMA,
        reasoningEffort: 'high',
        maxCompletionTokens: 16_000,
      })
      const checked = checkReview(res.parsed, statements, doc.text)
      reviewRows.push({
        case: `clean:${doc.id}`,
        problems: checked.problems.length,
        signalNotes: checked.signalNotes.length,
        flagged: checked.problems.length > 0,
        ms: res.latencyMs,
        usdPer1k: `$${(res.costUsd * 1000).toFixed(2)}`,
      })
      if (checked.problems.length > 0) {
        console.log(
          `  [clean:${doc.id}] problems=${JSON.stringify(checked.problems)}`,
        )
      }
    }

    // Deliberate factual flaw: turn Lafayette's scheduled agenda vote into
    // a completed "approved" vote (passes checkDraft, MUST be caught by reviewer).
    const lafDoc = GOLDEN_SET.find((d) => d.id === 'lafayette_grid_grant')!
    const flawedDraft = {
      ...lafDoc.referenceReceipt!,
      headline:
        'Lafayette Council approved $3.98M federal grant for power grid',
      status: 'approved' as const,
      plainEnglishSummary:
        "The Lafayette City Council voted to approve $3,982,500 in federal grant money for the Utilities Department's FY 25/26 budget. The grant comes from the U.S. Department of Energy through the state for the System Hardening and Resiliency Project.",
    }
    expect(checkDraft(flawedDraft, lafDoc.text)).toEqual([])
    const flawedStatements = draftStatements(flawedDraft)
    const flawedRes = await callOpenAiCompatChat<ReviewResult>({
      endpointUrl: museTarget.endpointUrl,
      apiKey: museTarget.apiKey,
      modelId: museTarget.modelId,
      wireModel: museTarget.wireModel,
      messages: buildReviewMessages(
        lafDoc.text,
        flawedStatements,
        'flawfence',
        lafDoc.title,
      ),
      schemaName: 'receipt_review',
      jsonSchema: REVIEW_JSON_SCHEMA,
      reasoningEffort: 'high',
      maxCompletionTokens: 16_000,
    })
    const flawedChecked = checkReview(
      flawedRes.parsed,
      flawedStatements,
      lafDoc.text,
    )
    const caughtFlaw = flawedChecked.problems.length > 0
    reviewRows.push({
      case: 'flawed:lafayette_fake_approved',
      problems: flawedChecked.problems.length,
      signalNotes: flawedChecked.signalNotes.length,
      flagged: caughtFlaw,
      ms: flawedRes.latencyMs,
      usdPer1k: `$${(flawedRes.costUsd * 1000).toFixed(2)}`,
    })
    console.table(reviewRows)
    if (caughtFlaw) {
      console.log(`  [flawed caught] ${flawedChecked.problems.join(' | ')}`)
    }
    expect(caughtFlaw).toBe(true)
  }, 120_000)
})
