export type Measure = (text: string) => number

// Splits text into lines no wider than maxWidth. A word wider than a whole
// line is broken by characters so nothing runs off the card.
export function wrapText(
  text: string,
  maxWidth: number,
  measure: Measure,
): Array<string> {
  const words = text.trim().split(/\s+/).filter(Boolean)
  const lines: Array<string> = []
  let line = ''
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word
    if (measure(candidate) <= maxWidth) {
      line = candidate
      continue
    }
    if (line) lines.push(line)
    line = ''
    let rest = word
    while (measure(rest) > maxWidth && rest.length > 1) {
      let cut = rest.length - 1
      while (cut > 1 && measure(rest.slice(0, cut)) > maxWidth) cut -= 1
      lines.push(rest.slice(0, cut))
      rest = rest.slice(cut)
    }
    line = rest
  }
  if (line) lines.push(line)
  return lines
}

// Keeps at most maxLines. When text is cut, the last line ends in an
// ellipsis that still fits.
export function clampLines(
  lines: Array<string>,
  maxLines: number,
  maxWidth: number,
  measure: Measure,
): Array<string> {
  if (lines.length <= maxLines) return lines
  const kept = lines.slice(0, Math.max(maxLines, 1))
  let last = kept[kept.length - 1]
  while (last.length > 0 && measure(`${last}…`) > maxWidth) {
    last = last.slice(0, -1).trimEnd()
  }
  kept[kept.length - 1] = `${last}…`
  return kept
}

// The largest size, stepping down, whose wrapped lines fit the box.
export function fitText(input: {
  text: string
  maxWidth: number
  maxHeight: number
  sizes: Array<number>
  lineHeight: number
  measureAt: (size: number) => Measure
}): { size: number; lines: Array<string> } {
  for (const size of input.sizes) {
    const lines = wrapText(input.text, input.maxWidth, input.measureAt(size))
    if (lines.length * size * input.lineHeight <= input.maxHeight) {
      return { size, lines }
    }
  }
  const size = input.sizes[input.sizes.length - 1]
  const measure = input.measureAt(size)
  const maxLines = Math.max(
    1,
    Math.floor(input.maxHeight / (size * input.lineHeight)),
  )
  return {
    size,
    lines: clampLines(
      wrapText(input.text, input.maxWidth, measure),
      maxLines,
      input.maxWidth,
      measure,
    ),
  }
}
