import { scrapePortal } from '../firecrawlLocal.js'
import type { ModelRunner } from '../models/provider.js'
import type {
  SourceCategory,
  V3BodyContractPatch,
  V3OutcomeSource,
} from '../types.js'

export interface PortalProbeResult {
  url: string
  statusCode: number
  title?: string
  html?: string
  markdown?: string
  links: Array<{ href: string; text: string }>
}

export interface PortalProbeFetcher {
  probe: (url: string) => Promise<PortalProbeResult>
}

export interface AdapterFactoryInput {
  mode: 'scout_body' | 'repair_source'
  bodySlug: string
  displayName?: string
  jurisdictionSlug: string
  category?: SourceCategory
  portalUrl: string
  previousError?: string
}

export interface AdapterFactoryDeps {
  probeFetcher: PortalProbeFetcher
  modelRunner?: ModelRunner
}

export interface AdapterFactoryOutput {
  mode: 'scout_body' | 'repair_source'
  contractPatch: V3BodyContractPatch
  fixtureFilename: string
  fixtureJson: string
  fixtureTestFilename: string
  fixtureTestSource: string
  mutatedProduction: false
}

function detectPlatform(
  url: string,
  htmlOrMarkdown: string,
  links: ReadonlyArray<{ href: string; text: string }>,
): V3BodyContractPatch['detectedPlatform'] {
  const haystack = `${url}\n${htmlOrMarkdown}\n${links.map((l) => l.href).join('\n')}`.toLowerCase()
  if (haystack.includes('legistar.com') || haystack.includes('webapi.legistar.com')) {
    return 'legistar'
  }
  if (haystack.includes('civicclerk.com') || haystack.includes('civicplus')) {
    return 'civicclerk'
  }
  if (haystack.includes('boarddocs.com')) {
    return 'boarddocs'
  }
  if (haystack.includes('granicus.com')) {
    return 'granicus'
  }
  if (haystack.includes('youtube.com/') || haystack.includes('youtu.be/')) {
    return 'youtube_channel'
  }
  if (haystack.includes('.rss') || haystack.includes('/feed') || haystack.includes('application/rss+xml')) {
    return 'rss'
  }
  const pdfLinks = links.filter((l) => l.href.toLowerCase().endsWith('.pdf'))
  if (pdfLinks.length >= 2) {
    return 'pdf_directory'
  }
  return 'html_index'
}

function resolveAbsoluteUrl(baseUrl: string, href: string): string | null {
  try {
    return new URL(href, baseUrl).toString()
  } catch {
    return null
  }
}

function extractOutcomeSources(
  baseUrl: string,
  links: ReadonlyArray<{ href: string; text: string }>,
): V3OutcomeSource[] {
  const seen = new Set<string>()
  const sources: V3OutcomeSource[] = []

  const classifiers: Array<{ kind: string; pattern: RegExp; defaultLabel: string }> = [
    { kind: 'minutes', pattern: /\bminutes\b|approved.?minutes/i, defaultLabel: 'Meeting Minutes' },
    { kind: 'agenda', pattern: /\bagenda\b|meeting.?packet/i, defaultLabel: 'Meeting Agendas' },
    { kind: 'ordinance', pattern: /\bordinance|resolution|legislation\b/i, defaultLabel: 'Ordinances & Resolutions' },
    { kind: 'video', pattern: /youtube\.com|youtu\.be|granicus|video|livestream|broadcast/i, defaultLabel: 'Meeting Videos' },
  ]

  for (const link of links) {
    const resolved = resolveAbsoluteUrl(baseUrl, link.href)
    if (!resolved || seen.has(resolved)) continue

    const combined = `${link.text} ${resolved}`
    for (const rule of classifiers) {
      if (rule.pattern.test(combined)) {
        seen.add(resolved)
        sources.push({
          label: link.text.trim() || rule.defaultLabel,
          url: resolved,
          kind: rule.kind,
        })
        break
      }
    }
  }

  if (sources.length === 0) {
    sources.push({
      label: 'Primary Portal Listing',
      url: baseUrl,
      kind: 'minutes',
    })
  }

  return sources
}

function extractHtmlLinks(html: string): Array<{ href: string; text: string }> {
  const links: Array<{ href: string; text: string }> = []
  const anchorRegex = /<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
  let match: RegExpExecArray | null
  while ((match = anchorRegex.exec(html)) !== null) {
    const href = match[1].trim()
    const text = match[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    if (href && !href.startsWith('#') && !href.startsWith('javascript:')) {
      links.push({ href, text })
    }
  }
  return links
}

export function createFirecrawlPortalProbeFetcher(options: {
  firecrawlLocalUrl?: string
  fetchFn?: typeof globalThis.fetch
}): PortalProbeFetcher {
  const fetchFn = options.fetchFn ?? globalThis.fetch
  const firecrawlBase = options.firecrawlLocalUrl?.replace(/\/+$/, '')

  return {
    async probe(url: string): Promise<PortalProbeResult> {
      if (firecrawlBase) {
        const page = await scrapePortal(firecrawlBase, url, fetchFn)
        const html = page.html ?? ''
        const markdown = page.markdown ?? ''
        const htmlLinks = html ? extractHtmlLinks(html) : []
        const rawLinks = (page.links ?? []).map((href) => ({
          href,
          text: '',
        }))
        return {
          url,
          statusCode: page.metadata?.statusCode ?? 200,
          title: page.metadata?.title,
          html,
          markdown,
          links: htmlLinks.length > 0 ? htmlLinks : rawLinks,
        }
      }

      const res = await fetchFn(url, { method: 'GET' })
      const html = await res.text()
      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
      return {
        url,
        statusCode: res.status,
        title: titleMatch?.[1]?.replace(/\s+/g, ' ').trim(),
        html,
        links: extractHtmlLinks(html),
      }
    },
  }
}

function buildFixtureTestSource(
  patch: V3BodyContractPatch,
  fixtureFilename: string,
): string {
  return [
    `// Auto-generated PR fixture test for declarative v3Bodies contract: ${patch.slug}`,
    `// Review before merging. Never mutates production directly.`,
    `import { describe, expect, it } from 'vitest'`,
    `import fixture from './${fixtureFilename}' with { type: 'json' }`,
    ``,
    `describe('v3Bodies contract: ${patch.slug}', () => {`,
    `  it('declares valid portal URLs, outcome sources, and lag windows', () => {`,
    `    expect(fixture.contractPatch.slug).toBe(${JSON.stringify(patch.slug)})`,
    `    expect(fixture.contractPatch.jurisdictionSlug).toBe(${JSON.stringify(patch.jurisdictionSlug)})`,
    `    expect(fixture.contractPatch.urls.length).toBeGreaterThan(0)`,
    `    expect(fixture.contractPatch.outcomeSources.length).toBeGreaterThan(0)`,
    `    expect(fixture.contractPatch.expectedMinutesLagDays).toBeGreaterThan(0)`,
    `    expect(fixture.contractPatch.graceDays).toBeGreaterThan(0)`,
    `    expect(fixture.contractPatch.requiresPrReview).toBe(true)`,
    `  })`,
    `})`,
    ``,
  ].join('\n')
}

interface ModelRefinementResponse {
  expectedMinutesLagDays?: number
  graceDays?: number
  notes?: string[]
}

const REFINEMENT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    expectedMinutesLagDays: { type: 'number' },
    graceDays: { type: 'number' },
    notes: { type: 'array', items: { type: 'string' } },
  },
}

/**
 * Handles `scout_body` and `repair_source` jobs by inspecting a parish portal
 * and emitting a declarative `v3Bodies` contract patch + PR-ready Vitest fixture.
 * Never mutates production directly.
 */
export async function generateBodyAdapterPatch(
  input: AdapterFactoryInput,
  deps: AdapterFactoryDeps,
): Promise<AdapterFactoryOutput> {
  const probe = await deps.probeFetcher.probe(input.portalUrl)
  const bodyContent = `${probe.markdown ?? ''}\n${probe.html ?? ''}`
  const detectedPlatform = detectPlatform(
    input.portalUrl,
    bodyContent,
    probe.links,
  )
  const outcomeSources = extractOutcomeSources(input.portalUrl, probe.links)

  let expectedMinutesLagDays = detectedPlatform === 'legistar' ? 10 : 14
  let graceDays = 7
  const notes: string[] = [
    `Probed ${input.portalUrl} (HTTP ${probe.statusCode}); detected platform: ${detectedPlatform}.`,
  ]
  if (input.previousError) {
    notes.push(`Repair triggered by prior error: ${input.previousError}`)
  }

  if (deps.modelRunner) {
    const refined = await deps.modelRunner.runStructured<ModelRefinementResponse>({
      schemaName: 'public_parish_adapter_refinement',
      jsonSchema: REFINEMENT_SCHEMA,
      temperature: 0,
      systemPrompt: [
        'You inspect probed Louisiana parish portal metadata to suggest reasonable minutes lag windows and operator review notes.',
        'Return conservative positive integer lag/grace days.',
      ].join(' '),
      userPrompt: JSON.stringify({
        mode: input.mode,
        bodySlug: input.bodySlug,
        portalUrl: input.portalUrl,
        detectedPlatform,
        outcomeSources,
        previousError: input.previousError ?? null,
      }),
    })
    if (
      typeof refined.data.expectedMinutesLagDays === 'number' &&
      refined.data.expectedMinutesLagDays > 0
    ) {
      expectedMinutesLagDays = Math.round(refined.data.expectedMinutesLagDays)
    }
    if (
      typeof refined.data.graceDays === 'number' &&
      refined.data.graceDays > 0
    ) {
      graceDays = Math.round(refined.data.graceDays)
    }
    if (Array.isArray(refined.data.notes)) {
      notes.push(...refined.data.notes)
    }
  }

  const uniqueUrls = [
    ...new Set([input.portalUrl, ...outcomeSources.map((s) => s.url)]),
  ]

  const contractPatch: V3BodyContractPatch = {
    slug: input.bodySlug,
    name: input.displayName ?? probe.title ?? input.bodySlug,
    jurisdictionSlug: input.jurisdictionSlug,
    category: input.category ?? 'parish',
    urls: uniqueUrls,
    outcomeSources,
    checkIntervalHours: 24,
    expectedMinutesLagDays,
    graceDays,
    status: probe.statusCode >= 200 && probe.statusCode < 400 ? 'active' : 'failing',
    detectedPlatform,
    notes,
    requiresPrReview: true,
  }

  const safeSlug = input.bodySlug.replace(/[^a-z0-9-_]/gi, '-')
  const fixtureFilename = `${safeSlug}.fixture.json`
  const fixtureTestFilename = `${safeSlug}.contract.test.ts`

  const fixtureJson = JSON.stringify(
    {
      probedAt: new Date().toISOString(),
      mode: input.mode,
      portalStatusCode: probe.statusCode,
      discoveredLinkCount: probe.links.length,
      contractPatch,
    },
    null,
    2,
  )

  const fixtureTestSource = buildFixtureTestSource(
    contractPatch,
    fixtureFilename,
  )

  return {
    mode: input.mode,
    contractPatch,
    fixtureFilename,
    fixtureJson,
    fixtureTestFilename,
    fixtureTestSource,
    mutatedProduction: false,
  }
}
