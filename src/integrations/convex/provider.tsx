import { ConvexAuthProvider } from '@convex-dev/auth/react'
import { ConvexReactClient } from 'convex/react'

import { api } from '../../../convex/_generated/api'

const convexUrl = import.meta.env.VITE_CONVEX_URL

// One client for the app. Route loaders use it for one-off reads, such as
// the receipt headline for the page title.
export const convexClient = convexUrl ? new ConvexReactClient(convexUrl) : null

export default function AppConvexProvider({
  children,
}: {
  children: React.ReactNode
}) {
  if (!convexClient) {
    return (
      <main className="p-6">
        <h1 className="text-2xl font-semibold">Convex is not configured.</h1>
        <p className="mt-3">
          Run <code>npx convex dev</code> to create <code>.env.local</code>,
          then restart the web server.
        </p>
      </main>
    )
  }

  return (
    <ConvexAuthProvider
      api={{
        refreshSession: api.auth.refreshSession,
        signOut: api.auth.signOut,
      }}
      client={convexClient}
    >
      {children}
    </ConvexAuthProvider>
  )
}
