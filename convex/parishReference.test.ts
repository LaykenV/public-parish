import { describe, expect, test } from 'vitest'

import { referenceContextText, referenceNotesFor } from './parishReference'

describe('curated parish reference notes', () => {
  test('injects nothing on plain factual questions to avoid context bloat', () => {
    expect(
      referenceNotesFor('How much did BREC lose in the 2022 tax roll?', {
        jurisdictionSlug: 'east-baton-rouge-parish',
        categories: ['audit_waste'],
      }),
    ).toEqual([])
  })

  test('injects compact official meeting/portal links when asked how to speak or attend', () => {
    const notes = referenceNotesFor(
      'Can I speak at the Lafayette council meeting and where do I find the agenda?',
      { jurisdictionSlug: 'lafayette-parish' },
    )
    expect(notes).toHaveLength(1)
    expect(notes[0].url).toContain('lafayettela.gov')
    expect(referenceContextText(notes)).toContain('705 W. University Ave.')
  })

  test('caps injected notes at 2 even when multiple agencies match', () => {
    const notes = referenceNotesFor(
      'Where can I attend meetings for LPSC, ITEP, and LLA audits?',
      { jurisdictionSlug: 'east-baton-rouge-parish' },
    )
    expect(notes.length).toBeLessThanOrEqual(2)
  })
})
