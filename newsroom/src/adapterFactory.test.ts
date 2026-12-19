// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { generateBodyAdapterPatch } from './workflows/adapterFactory.js'

describe('adapterFactory declarative v3Bodies contract patch generation', () => {
  it('generates a PR-ready declarative contract patch and Vitest fixture without mutating prod', async () => {
    const result = await generateBodyAdapterPatch(
      {
        mode: 'scout_body',
        bodySlug: 'orleans-city-council',
        displayName: 'New Orleans City Council',
        jurisdictionSlug: 'orleans-parish',
        category: 'parish',
        portalUrl: 'https://cityofno.legistar.com/Calendar.aspx',
      },
      {
        probeFetcher: {
          async probe(url) {
            return {
              url,
              statusCode: 200,
              title: 'New Orleans Legistar Calendar',
              html: '<a href="/MeetingDetail.aspx">Approved Minutes</a><a href="/Legislation.aspx">Ordinances</a>',
              links: [
                {
                  href: 'https://cityofno.legistar.com/Calendar.aspx?View=Minutes',
                  text: 'Council Meeting Minutes',
                },
                {
                  href: 'https://cityofno.legistar.com/Legislation.aspx',
                  text: 'Ordinances and Resolutions',
                },
                {
                  href: 'https://www.youtube.com/@NewOrleansCityCouncil',
                  text: 'Council Meeting Videos',
                },
              ],
            }
          },
        },
      },
    )

    expect(result.mutatedProduction).toBe(false)
    expect(result.contractPatch.requiresPrReview).toBe(true)
    expect(result.contractPatch.slug).toBe('orleans-city-council')
    expect(result.contractPatch.jurisdictionSlug).toBe('orleans-parish')
    expect(result.contractPatch.detectedPlatform).toBe('legistar')
    expect(result.contractPatch.expectedMinutesLagDays).toBe(10)
    expect(result.contractPatch.outcomeSources.map((s) => s.kind)).toEqual([
      'minutes',
      'ordinance',
      'video',
    ])

    const parsedFixture = JSON.parse(result.fixtureJson) as {
      contractPatch: { slug: string; requiresPrReview: boolean }
    }
    expect(parsedFixture.contractPatch.slug).toBe('orleans-city-council')
    expect(parsedFixture.contractPatch.requiresPrReview).toBe(true)

    expect(result.fixtureFilename).toBe('orleans-city-council.fixture.json')
    expect(result.fixtureTestFilename).toBe('orleans-city-council.contract.test.ts')
    expect(result.fixtureTestSource).toContain("describe('v3Bodies contract: orleans-city-council'")
    expect(result.fixtureTestSource).toContain('requiresPrReview).toBe(true)')
  })

  it('records prior repair errors in repair_source mode', async () => {
    const result = await generateBodyAdapterPatch(
      {
        mode: 'repair_source',
        bodySlug: 'st-tammany-council',
        jurisdictionSlug: 'st-tammany-parish',
        portalUrl: 'https://stpgov.example.gov/council/minutes',
        previousError: 'HTTP 404 on legacy /agendas.php',
      },
      {
        probeFetcher: {
          async probe(url) {
            return {
              url,
              statusCode: 200,
              title: 'St. Tammany Parish Council Minutes',
              links: [
                { href: '/files/2026-05-minutes.pdf', text: 'May 2026 Minutes PDF' },
                { href: '/files/2026-04-minutes.pdf', text: 'April 2026 Minutes PDF' },
              ],
            }
          },
        },
      },
    )

    expect(result.mode).toBe('repair_source')
    expect(result.contractPatch.detectedPlatform).toBe('pdf_directory')
    expect(result.contractPatch.notes.join('\n')).toContain(
      'HTTP 404 on legacy /agendas.php',
    )
    expect(result.mutatedProduction).toBe(false)
  })
})
