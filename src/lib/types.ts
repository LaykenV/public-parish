import type { FunctionReturnType } from 'convex/server'

import type { api } from '../../convex/_generated/api'

export type PublicReceipt = NonNullable<
  FunctionReturnType<typeof api.receipts.public.bySlug>
>
export type PublicReceiptCard = FunctionReturnType<
  typeof api.receipts.public.trackerCards
>[number]
export type Tracker = FunctionReturnType<typeof api.trackers.featured>[number]
export type RadarItem = FunctionReturnType<
  typeof api.receipts.public.videoRadar
>[number]
export type AskResult = FunctionReturnType<typeof api.ask.ask>
export type FollowTarget = {
  targetType: 'jurisdiction' | 'tracker'
  targetKey: string
}
