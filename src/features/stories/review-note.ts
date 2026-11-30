import { formatDate } from '../discovery/format'

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

/**
 * The review line under a story or ballot-measure title. A planned review
 * date stays "planned" only until it passes. After that the page says the
 * review has not been published instead of presenting an old date as a plan.
 * `today` is a calendar day, `YYYY-MM-DD`.
 */
export function storyReviewNote(
  reviewedThrough: string,
  nextReviewAt: string,
  today: string,
): string {
  const reviewed = `Reviewed through ${formatDate(reviewedThrough)}.`
  const overdue =
    ISO_DAY.test(nextReviewAt) && ISO_DAY.test(today) && nextReviewAt < today
  return overdue
    ? `${reviewed} The review planned for ${formatDate(nextReviewAt)} has not been published.`
    : `${reviewed} Next review planned ${formatDate(nextReviewAt)}.`
}
