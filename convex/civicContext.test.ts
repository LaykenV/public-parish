import { describe, expect, test } from 'vitest'

import {
  MAX_CIVIC_NOTES,
  civicContextText,
  civicNotesFor,
} from './civicContext'

const keys = (question: string, about?: Parameters<typeof civicNotesFor>[1]) =>
  civicNotesFor(question, about).map((note) => note.key)

describe('civicNotesFor', () => {
  test('the ITEP schools question gets the ITEP note first', () => {
    expect(keys('What is ITEP and how does it affect local schools?')[0]).toBe(
      'itep',
    )
  })

  test('a meeting question gets the Open Meetings note', () => {
    expect(keys('How do I speak at a school board meeting?')).toContain(
      'open_meetings',
    )
  })

  test('a utility question gets the LPSC note', () => {
    expect(keys('How do utility rate hikes work?')[0]).toBe('lpsc')
  })

  test('the receipt or tracker being asked about brings its note', () => {
    expect(
      keys('Who pays for this?', {
        text: 'Entergy seeks a first-year tax break',
        categories: ['tax_breaks'],
      }),
    ).toEqual(['itep'])
  })

  test('words in the question outrank the record', () => {
    expect(
      keys('Can I comment at the meeting?', {
        text: 'Entergy rate case',
        categories: ['utilities'],
      }),
    ).toEqual(['open_meetings', 'lpsc'])
  })

  test('a road question gets the roads note, not CPRA', () => {
    expect(keys('Who decides which roads get paved in my parish?')).toEqual([
      'roads',
    ])
  })

  test('a flood question still gets the CPRA note', () => {
    expect(keys('Who pays for levee and flood protection?')[0]).toBe('cpra')
  })

  test('the coastal_infra category alone brings no note', () => {
    expect(
      keys('Who pays for this?', {
        text: 'Rapides Parish approves $67,252 for road paving',
        categories: ['coastal_infra'],
      }),
    ).toEqual(['roads'])
  })

  test('an off-topic question gets no note, and notes are capped', () => {
    expect(keys('What is the weather tomorrow?')).toEqual([])
    expect(
      keys(
        'ITEP tax break, LPSC rate case, audit, coastal levee, budget, and the meeting agenda',
      ),
    ).toHaveLength(MAX_CIVIC_NOTES)
  })
})

describe('civicContextText', () => {
  test('writes each note as its title and paragraphs', () => {
    const text = civicContextText(civicNotesFor('What is ITEP?'))
    expect(text.startsWith('Industrial tax breaks (ITEP)\n')).toBe(true)
    expect(text).toContain('capped at 80%')
  })
})
