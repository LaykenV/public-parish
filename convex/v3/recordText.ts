import {
  markerLine,
  neutralizeMarkers,
  parseRecord,
} from '../receipts/locators'

// Older OCR exports kept line breaks but lost the PDF page map. Derive
// reproducible archive line ranges, never PDF page numbers, without rewriting
// the original text or its hash. All three readers must see identical ranges.
export function locatedRecordText(text: string): string {
  if (parseRecord(text).segments.length > 1 || !text.trim().includes('\n'))
    return text
  const lines = neutralizeMarkers(text).split(/\r\n?|\n/)
  const blocks: string[] = []
  for (let start = 0; start < lines.length;) {
    let end = Math.min(start + 32, lines.length)
    if (end < lines.length) {
      // Prefer a paragraph break so a motion can stay with its vote.
      for (let n = end; n > start + 16; n--) {
        if (!lines[n - 1].trim()) {
          end = n
          break
        }
      }
    }
    blocks.push(
      markerLine('Section', 'archive lines ' + (start + 1) + '-' + end),
      ...lines.slice(start, end),
    )
    start = end
  }
  return blocks.join('\n')
}
