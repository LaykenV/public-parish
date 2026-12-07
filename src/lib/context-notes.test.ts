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
    ['cpra', { category: 'coastal_infra' as const }],
    ['local', { headline: 'Council sets a vote on the $900 million budget' }],
  ])('picks the %s note', (key, overrides) => {
    expect(contextNoteFor(receipt(overrides))?.key).toBe(key)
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
