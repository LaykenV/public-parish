import { createFileRoute } from '@tanstack/react-router'

import { NotFound } from '../features/site/site-shell'

// A matched catch-all keeps the SPA shell on unknown URLs.
export const Route = createFileRoute('/$')({
  component: NotFound,
})
