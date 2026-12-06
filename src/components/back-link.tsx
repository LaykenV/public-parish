import { Link, useRouter } from '@tanstack/react-router'

// The way out of a receipt or a tracker. A reader who came from another
// page here goes back to it, filters and scroll included. A deep link, such
// as one from a video bio, has no page to go back to, so it goes home.
export function BackLink() {
  const router = useRouter()
  return (
    <Link
      className="back-link"
      onClick={(event) => {
        // A new-tab click stays a plain link to the home page.
        if (
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return
        if (!router.history.canGoBack()) return
        event.preventDefault()
        router.history.back()
      }}
      to="/"
    >
      <svg
        aria-hidden="true"
        fill="none"
        height="16"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2.2"
        viewBox="0 0 16 16"
        width="16"
      >
        <path d="M14 8H2.5M7 3.5 2.5 8 7 12.5" />
      </svg>
      Back
    </Link>
  )
}
