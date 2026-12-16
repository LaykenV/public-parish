import { createRouter as createTanStackRouter } from '@tanstack/react-router'

import { RouteError } from './components/site-shell'
import { rememberedPlace } from './lib/remembered-place'
import { routeTree } from './routeTree.gen'

export function getRouter() {
  // Restore the choice only on a fresh visit. Shared links and Back keep their own filters.
  if (
    typeof window !== 'undefined' &&
    location.pathname === '/' &&
    !location.search &&
    !location.hash
  ) {
    const place = rememberedPlace()
    if (place) history.replaceState(history.state, '', '/?place=' + place)
  }
  const router = createTanStackRouter({
    routeTree,
    defaultErrorComponent: RouteError,
    scrollRestoration: true,
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
  })

  return router
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>
  }
}
