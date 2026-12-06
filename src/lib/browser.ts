import { ConvexError } from 'convex/values'

const TOKEN_KEY = 'public-parish:browser-token'

export function randomHex(bytes: number): string {
  const values = crypto.getRandomValues(new Uint8Array(bytes))
  return Array.from(values, (value) =>
    value.toString(16).padStart(2, '0'),
  ).join('')
}

// A random id for rate limits on Ask and error reports. It names no one.
export function browserToken(): string {
  try {
    const saved = window.localStorage.getItem(TOKEN_KEY)
    if (saved && /^[0-9a-f]{32}$/.test(saved)) return saved
  } catch {
    // Storage can be blocked. A fresh token still works for this visit.
  }
  const token = randomHex(16)
  try {
    window.localStorage.setItem(TOKEN_KEY, token)
  } catch {
    // Same as above.
  }
  return token
}

// The message a ConvexError carries for residents, or the fallback.
export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ConvexError) {
    const data: unknown = error.data
    if (typeof data === 'string') return data
    if (
      typeof data === 'object' &&
      data !== null &&
      'message' in data &&
      typeof data.message === 'string'
    ) {
      return data.message
    }
  }
  return fallback
}
