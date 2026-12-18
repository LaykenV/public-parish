// Public portals for a detached operator replay only. No catalog or cron.
export const boards = {
  rpsb: {
    parish: 'rapides-parish',
    name: 'Rapides Parish School Board',
    index: 'https://go.boarddocs.com/la/rpsb/Board.nsf/vpublic?open',
    archiveOnly: false,
  },
  apsb: {
    parish: 'ascension-parish',
    name: 'Ascension Parish School Board',
    index: 'https://go.boarddocs.com/la/apsb/Board.nsf/Public',
    archiveOnly: false,
  },
  sbpsb: {
    parish: 'st-bernard-parish',
    name: 'St. Bernard Parish School District',
    index: 'https://go.boarddocs.com/la/sbpsb/Board.nsf/Public',
    archiveOnly: true,
  },
} as const

export type Board = keyof typeof boards

export function boardKey(key: unknown): key is Board {
  return (
    typeof key === 'string' && Object.prototype.hasOwnProperty.call(boards, key)
  )
}

export function requireBoardDocs(ok: unknown): asserts ok {
  if (!ok) throw new Error('Unverified public BoardDocs record.')
}

const BOARD_ID = /^[A-Z0-9]{12}$/
const MEETING_DAY_RE =
  /^(?:([A-Za-z]+), )?([A-Za-z]+) (\d{1,2}), (20\d\d)(?: \(([A-Za-z]+)\))?$/
const MANUAL_ONLY_RE =
  /\b(?:executive session|closed session|in camera|disciplin\w*|student|pupil|expuls\w*|appeal|personnel|complaint\w*|leave requests?|grievance\w*|confidential)\b/i
const ACTION_RE = /^Action(?:,|$)/i
const CONSENT_RE = /^Action \(Consent\)/i
const FINAL_RES_RE = /^Final Resolution: (Motion Carries|Motion Fails)$/
const MOTION_PREFIX_RE = /^(?:Motion by |Final Resolution:|Aye:|Nay:)/i
const MOVED_BY_RE = /^Motion by .+, second by .+\.$/

export function publicUrl(board: Board, id: string) {
  requireBoardDocs(boardKey(board) && BOARD_ID.test(id))
  return new URL('goto?open&id=' + id, boards[board].index).href
}

export type Meeting = {
  id: string
  url: string
  day: string
  title: string
}

export type AgendaItem = {
  id: string
  url: string
  category: string
  subject: string
  type: string
  hasAttachment: boolean
}

// The accordion, meeting header and item panel spell the same date three
// different ways. Check the weekday too. Never use the scrape or post date.
const months =
  'January February March April May June July August September October November December'.split(
    ' ',
  )
const weekdays =
  'Sunday Monday Tuesday Wednesday Thursday Friday Saturday'.split(' ')

export function meetingDay(label: string) {
  const match = MEETING_DAY_RE.exec(label)
  requireBoardDocs(match)
  const [, longDay, month, number, year, shortDay] = match
  const index = months.findIndex(
    (name) => month === name || month === name.slice(0, 3),
  )
  const date = new Date(Date.UTC(Number(year), index, Number(number)))
  const day = weekdays[date.getUTCDay()]
  requireBoardDocs(
    index >= 0 &&
      date.getUTCMonth() === index &&
      (!longDay || longDay === day) &&
      (!shortDay || shortDay === day.slice(0, 3)),
  )
  return date.toISOString().slice(0, 10)
}

// The portal repeats item numbers in different categories. Sample public
// actions in source order before consent or informational items. Never fetch
// a case file, a closed session or a personnel record to fill a sample.
export function manualOnly(item: AgendaItem) {
  return MANUAL_ONLY_RE.test(`${item.category} ${item.subject}`)
}

export function itemPriority(item: AgendaItem) {
  if (ACTION_RE.test(item.type)) return 0
  if (CONSENT_RE.test(item.type)) return 1
  return 2
}

// Count names only inside ONE portal motion. A recommended action, a bare
// tally or a finalresolution CSS class alone cannot establish a result.
// Keep the printed resolution independent of arithmetic or any quorum rule.
const labels = ['Aye', 'Nay', 'Abstain', 'Absent', 'Not Voting'] as const
type Label = (typeof labels)[number]
const person = /^\p{L}[\p{L}\p{M}.'’-]*(?: \p{L}[\p{L}\p{M}.'’-]*)+$/u

export function recordedVote(lines: string[]) {
  const [motion, moved, resolution, ...roll] = lines
  const final = FINAL_RES_RE.exec(resolution)
  if (
    !motion ||
    MOTION_PREFIX_RE.test(motion) ||
    !MOVED_BY_RE.test(moved) ||
    !final
  )
    return null
  const counts: Partial<Record<Label, number>> = {}
  const seen = new Set<string>()
  for (const line of roll) {
    const label = labels.find((name) => line.startsWith(name + ': '))
    if (!label || counts[label] !== undefined) return null
    const names = line.slice(label.length + 2).split(', ')
    for (const name of names) {
      const key = name.normalize('NFKC').toLowerCase()
      if (!person.test(name) || seen.has(key)) return null
      seen.add(key)
    }
    counts[label] = names.length
  }
  if (!counts.Aye && !counts.Nay) return null
  // A missing category remains absent. No invented zeroes or unanimity.
  return { motion, resolution: final[1], counts }
}
