import { expect, test } from 'vitest'
import { summaryParagraphs } from './summary-paragraphs'

test('keeps agency and parish names together across paragraph breaks', () => {
  const first =
    'The Lafayette City Council is scheduled to take a final vote on adding $3,982,500 in federal grant money to the Utilities Department’s FY 25/26 budget.'
  const second =
    'The grant comes from the U.S. Department of Energy through the state for the System Hardening and Resiliency Project.'
  expect(summaryParagraphs(first + ' ' + second)).toEqual([first, second])
  const third =
    'St. Tammany Parish received a separate award from the same program for work on the local grid.'
  expect(summaryParagraphs(first + ' ' + third)).toEqual([first, third])
})

test('leaves short summaries intact, including punctuation and amounts', () => {
  const text = 'How much? The parish budgeted $1.25 million. No vote yet.'
  expect(summaryParagraphs(text)).toEqual([text])
  expect(summaryParagraphs()).toEqual([])
})
