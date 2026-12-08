import { describe, expect, test } from 'vitest'

import { CONTEXT_NOTES, contextNoteFor } from './context-notes'

type Input = Parameters<typeof contextNoteFor>[0]

function receipt(overrides: Partial<Input> = {}): Input {
  return {
    sourceName: 'Lafayette Consolidated Government',
    category: 'other',
    jurisdictionSlug: 'lafayette-parish',
    headline: 'Council names a new board member',
    tldrBullets: ['The council named a member.'],
    moneyImpact: { summary: 'No money is stated.' },
    ...overrides,
  }
}

describe('contextNoteFor', () => {
  test.each([
    [
      'itep',
      {
        sourceName: 'Board of Commerce and Industry',
        category: 'tax_breaks' as const,
        jurisdictionSlug: 'louisiana' as const,
        headline: 'Entergy gets a $57 million property tax break',
      },
    ],
    ['itep', { headline: 'Plant asks for an ITEP renewal' }],
    [
      'lpsc',
      {
        sourceName: 'Louisiana Public Service Commission',
        category: 'utilities' as const,
        jurisdictionSlug: 'louisiana' as const,
      },
    ],
    [
      'lla',
      {
        sourceName: 'Louisiana Legislative Auditor',
        category: 'audit_waste' as const,
      },
    ],
    [
      'jlcb',
      {
        sourceName: 'Joint Legislative Committee on the Budget',
        jurisdictionSlug: 'louisiana' as const,
        headline: 'Lawmakers approve a budget change',
      },
    ],
    [
      'cpra',
      {
        category: 'coastal_infra' as const,
        headline: 'Parish approves a $2 million drainage canal project',
      },
    ],
    [
      'cpra',
      {
        sourceName: 'Coastal Protection and Restoration Authority',
        category: 'coastal_infra' as const,
        jurisdictionSlug: 'louisiana' as const,
        headline: 'State signs a marsh restoration contract',
      },
    ],
    [
      'roads',
      {
        category: 'coastal_infra' as const,
        headline: 'Council awards a $1.4 million street resurfacing contract',
      },
    ],
    ['local', { headline: 'Council sets a vote on the $900 million budget' }],
  ])('picks the %s note', (key, overrides) => {
    expect(contextNoteFor(receipt(overrides))?.key).toBe(key)
  })

  // Regression: the coastal_infra category alone used to pick the CPRA
  // note, so a parish paving job showed a coastal restoration explainer.
  // The text is the live Rapides Parish receipt.
  test('a Rapides Parish road paving receipt gets the roads note, not CPRA', () => {
    const note = contextNoteFor(
      receipt({
        sourceName: 'Rapides Parish Police Jury',
        category: 'coastal_infra',
        jurisdictionSlug: 'rapides-parish',
        headline: 'Downs Lane road project could add $67,252.00 on November 30',
        plainEnglishSummary:
          'The Rapides Parish Police Jury could vote on November 30, 2026, to add $67,252.00 to the Downs Lane Improvements project. The extra money would pay for paving fabric to reduce reflective cracking.',
        tldrBullets: [
          'Change Order No. 1 would add $67,252.00 to Project 3540 for Downs Lane Improvements.',
          'The extra work adds paving fabric to mitigate reflective cracking.',
        ],
        moneyImpact: {
          summary:
            'Change Order No. 1 would add $67,252.00 to Project 3540, bringing the new total cost to $473,824.50.',
        },
      }),
    )
    expect(note?.key).toBe('roads')
    expect(note?.title).toBe('Roads and local public works')
  })

  test('the coastal_infra category alone picks no note', () => {
    expect(contextNoteFor(receipt({ category: 'coastal_infra' }))).toBeNull()
  })

  test('a receipt that fits no process gets no note', () => {
    expect(contextNoteFor(receipt())).toBeNull()
    // A statewide budget item is not a local budget.
    expect(
      contextNoteFor(
        receipt({ jurisdictionSlug: 'louisiana', headline: 'A budget item' }),
      ),
    ).toBeNull()
  })

  test('a specific process beats the local note', () => {
    expect(
      contextNoteFor(
        receipt({ headline: 'Council budget hearing on the ITEP request' }),
      )?.key,
    ).toBe('itep')
  })

  test('notes stay plain: no em dashes and short paragraphs', () => {
    for (const note of Object.values(CONTEXT_NOTES)) {
      for (const paragraph of note.paragraphs) {
        expect(paragraph).not.toContain('—')
        expect(paragraph.length).toBeLessThan(320)
      }
    }
  })
})
