// The one gate for links that leave the site. Only http and https get
// through, so a stored "javascript:" URL can never become a link.
export function safeHttpUrl(value: string | undefined): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? url.href
      : null
  } catch {
    return null
  }
}

export function hostnameOf(value: string): string {
  const safe = safeHttpUrl(value)
  return safe ? new URL(safe).hostname.replace(/^www\./, '') : ''
}
