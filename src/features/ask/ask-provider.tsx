import { createContext, lazy, Suspense, useContext, useState } from 'react'
import type { JurisdictionSlug } from '../../../convex/validators'

export type AskOptions = {
  place?: JurisdictionSlug
  receiptSlug?: string
  matterSlug?: string
  trackerSlug?: string
}

const AskDrawer = lazy(() => import('./ask-drawer'))
const Context = createContext<{
  openAsk: (options?: AskOptions) => void
} | null>(null)

export function useAsk() {
  const value = useContext(Context)
  if (!value) throw new Error('Ask needs an AskProvider')
  return value
}

export function AskProvider({ children }: { children: React.ReactNode }) {
  const [request, setRequest] = useState<AskOptions | null>(null)
  const [open, setOpen] = useState(false)
  function openAsk(options: AskOptions = {}) {
    setRequest(options)
    setOpen(true)
  }
  return (
    <Context.Provider value={{ openAsk }}>
      {children}
      {/* Keep drafts and pending answers in this tab while the drawer is closed. */}
      {request && (
        <Suspense fallback={null}>
          <AskDrawer
            options={request}
            open={open}
            close={() => setOpen(false)}
          />
        </Suspense>
      )}
    </Context.Provider>
  )
}
