import { describe, expect, test } from 'vitest'

import {
  MAX_SEARCH_TERMS,
  MAX_SIGNAL_TERMS,
  parseQuestion,
  questionWords,
  signalTerms,
} from './askQuery'

describe('questionWords', () => {
  test('lowercases, drops apostrophes and keeps dollar figures whole', () => {
    expect(questionWords("What's the $57,037,500 break? It's big.")).toEqual([
      'whats',
      'the',
      '$57,037,500',
      'break',
      'its',
      'big',
    ])
  })
})

describe('parseQuestion', () => {
  test('the ITEP starter searches its real words and reads tax breaks', () => {
    expect(
      parseQuestion('Who got the biggest ITEP tax breaks recently?'),
    ).toEqual({
      terms: 'itep tax breaks',
      categories: ['tax_breaks'],
      jurisdictionSlug: undefined,
    })
  })

  test('the electric bills starter reads utilities', () => {
    expect(
      parseQuestion('What is happening with Louisiana electric bills?'),
    ).toEqual({
      terms: 'electric bills',
      categories: ['utilities'],
      jurisdictionSlug: undefined,
    })
  })

  test('the audit starter reads audit_waste', () => {
    expect(parseQuestion('Latest parish audit findings?')).toEqual({
      terms: 'audit findings',
      categories: ['audit_waste'],
      jurisdictionSlug: undefined,
    })
  })

  test('a place question names the place and no category', () => {
    expect(
      parseQuestion("What's happening in Lafayette Parish this month?"),
    ).toEqual({
      terms: 'lafayette',
      categories: [],
      jurisdictionSlug: 'lafayette-parish',
    })
  })

  test('phrases match as whole words only', () => {
    expect(
      parseQuestion('Any new tax relief or a data center?').categories,
    ).toEqual(['tax_breaks', 'industry_land'])
    // "power" alone is a cue, "powerful" is not.
    expect(parseQuestion('Who is most powerful here?').categories).toEqual([])
    // "land" is a cue, "island" is not.
    expect(parseQuestion('Grand Isle island news').categories).toEqual([])
  })

  test('categories follow the order the question names them, three at most', () => {
    expect(
      parseQuestion(
        'Did the budget, the drainage plan, the audit and the rezoning pass?',
      ).categories,
    ).toEqual(['contracts_spending', 'coastal_infra', 'audit_waste'])
  })

  test('each place name maps to its parish', () => {
    const place = (question: string) => parseQuestion(question).jurisdictionSlug
    expect(place('Pineville roads')).toBe('rapides-parish')
    expect(place('Alexandria council votes')).toBe('rapides-parish')
    expect(place('Rapides budget')).toBe('rapides-parish')
    expect(place('Baton Rouge contracts')).toBe('east-baton-rouge-parish')
    expect(place('East Baton Rouge drainage')).toBe('east-baton-rouge-parish')
    expect(place('EBR schools')).toBe('east-baton-rouge-parish')
    expect(place('Statewide power rates')).toBeUndefined()
  })

  test('a question of only stop words has no terms', () => {
    expect(parseQuestion("What's happening right now?")).toEqual({
      terms: '',
      categories: [],
      jurisdictionSlug: undefined,
    })
  })

  test('keeps distinct terms and caps them for full-text search', () => {
    const question = Array.from({ length: 30 }, (_, index) => `word${index}`)
      .concat(['word1', 'word2'])
      .join(' ')
    const terms = parseQuestion(question).terms.split(' ')
    expect(terms).toHaveLength(MAX_SEARCH_TERMS)
    expect(new Set(terms).size).toBe(MAX_SEARCH_TERMS)
  })

  test('conversational filler is not searched', () => {
    expect(
      parseQuestion('Tell me about the Meta data center in Richland Parish'),
    ).toEqual({
      terms: 'meta data center richland',
      categories: ['industry_land'],
      jurisdictionSlug: undefined,
    })
    expect(
      parseQuestion(
        "Please explain how Louisiana's utility rate hikes work and what they mean for people",
      ).terms,
    ).toBe('utility rate hikes they')
  })
})

describe('signalTerms', () => {
  test('picks the longest words first, at least four letters', () => {
    expect(signalTerms('meta data center richland')).toEqual([
      'richland',
      'center',
      'meta',
      'data',
    ])
    expect(signalTerms('itep tax breaks')).toEqual(['breaks', 'itep'])
  })

  test('caps the words and skips one-word terms and dollar figures', () => {
    expect(
      signalTerms('entergy spacex amazon charles vermilion bossier'),
    ).toHaveLength(MAX_SIGNAL_TERMS)
    expect(signalTerms('richland')).toEqual([])
    expect(signalTerms('$57,037,500 entergy')).toEqual(['entergy'])
  })
})
