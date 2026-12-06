import { safeHttpUrl } from '../lib/safe-url'

// Every link that leaves the site goes through here. A link that is not
// http or https renders as plain text.
export function ExternalLink({
  href,
  className,
  children,
}: {
  href: string | undefined
  className?: string
  children: React.ReactNode
}) {
  const safe = safeHttpUrl(href)
  if (!safe) return <span className={className}>{children}</span>
  return (
    <a
      className={className}
      href={safe}
      rel="noopener noreferrer"
      target="_blank"
    >
      {children}
    </a>
  )
}
