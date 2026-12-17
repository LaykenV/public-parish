// Keep titles, initials and Louisiana place names with the words that follow.
const abbreviation =
  /\b(?:[A-Z]|St|La|No|Gov|Rep|Sen|Dr|Mr|Ms|Mrs|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.$/

export function summaryParagraphs(text = '') {
  const paragraphs: string[] = []
  let start = 0
  function append(sentence: string) {
    const last = paragraphs.length - 1
    if (last >= 0 && paragraphs[last].length + sentence.length < 235)
      paragraphs[last] += ' ' + sentence
    else paragraphs.push(sentence)
  }
  for (const match of text.matchAll(/[.!?] (?=[A-Z])/g)) {
    const sentence = text.slice(start, match.index + 1)
    if (abbreviation.test(sentence)) continue
    append(sentence)
    start = match.index + 2
  }
  if (start < text.length) append(text.slice(start))
  return paragraphs
}
