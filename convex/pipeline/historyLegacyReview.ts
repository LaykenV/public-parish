// An old URL may appear in mail, a bookmark, or a saved reply without any
// click record. Keep the owner's decision on that receipt, independently
// of which pipeline generation is serving readers.
import {
  paginationOptsValidator,
  paginationResultValidator,
} from 'convex/server'
import { literals } from 'convex-helpers/validators'
import { v } from 'convex/values'
import type { Infer } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import { internalQuery, internalMutation } from '../_generated/server'
import type { QueryCtx } from '../_generated/server'
import { parseRecord } from '../receipts/locators'
import schema from '../schema'
import { storedCitation } from '../validators'
import { assessLegacy, claims, published, reviewer } from './historyLegacy'
import { getEvent, getMatter } from './history'
import {
  exactPassage,
  inspectedArchive,
  inspectSelection,
  selectedClaim,
  selection,
  supportsClaim,
} from './historyLegacyProof'
import type { Archive, Inspected, Target } from './historyLegacyProof'
import { legacyDisposition, legacyPassage } from './historySchema'
import { sameCitation } from './work'

const AMOUNT_TEXT_RE = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/
const UNRESOLVED_STATES = new Set(['changed', 'revoked', 'unreviewed'])

type Row = Doc<'receipts'>
type Head = Doc<'historyLegacyDecisions'>
const limit = 32
const receiptId = v.id('receipts')
const decisionId = v.id('historyLegacyDecisions')
const owner = { reviewer: v.string(), reason: v.string() }
const claim = v.object({ key: v.string(), text: v.string() })
const kind = literals('archive', 'replacement', 'superseded', 'correction')
const note = literals('superseded', 'correction', 'revoked')
const disposition = literals(
  'review',
  'archive',
  'replacement',
  'superseded',
  'correction',
  'revoked',
)

export const legacyNoticeValidator = v.object({
  state: disposition,
  publishedAt: v.number(),
  redirectEventKey: v.optional(v.string()),
  notices: v.array(
    v.object({
      kind: note,
      claimKey: v.string(),
      previous: v.string(),
      text: v.string(),
      reviewedAt: v.number(),
      citation: storedCitation,
    }),
  ),
})
export type LegacyNotice = Infer<typeof legacyNoticeValidator>
const claimStatus = claim.extend({
  state: v.union(legacyDisposition, literals('unreviewed', 'changed')),
  decisionId: v.optional(decisionId),
})
type ClaimStatus = Infer<typeof claimStatus>

function visible(row: Row | null): row is Row & { publishedAt: number } {
  return row?.reviewState === 'verified' && row.publishedAt !== undefined
}
async function heads(ctx: QueryCtx, id: Id<'receipts'>) {
  return ctx.db
    .query('historyLegacyDecisions')
    .withIndex('by_receiptId_and_current', (q) =>
      q.eq('receiptId', id).eq('current', true),
    )
    .take(limit + 1)
}

function targetReader(
  ctx: QueryCtx,
  row: Row,
  archive: Archive,
  keepHistorical = false,
) {
  const cache = new Map<string, Inspected | null>()
  return async (ids: Infer<typeof selection>) => {
    const k = JSON.stringify([ids.linkId, ids.evidenceId, ids.draftId])
    if (!cache.has(k))
      cache.set(
        k,
        await inspectSelection(ctx, row, archive, ids, keepHistorical),
      )
    return cache.get(k)
  }
}

function sameTarget(a: Target, b: Target) {
  return (
    a.digest === b.digest &&
    a.eventKey === b.eventKey &&
    a.matterKey === b.matterKey &&
    a.versionKey === b.versionKey &&
    a.generation === b.generation &&
    a.contentHash === b.contentHash &&
    a.originalEventKey === b.originalEventKey &&
    a.exact === b.exact &&
    a.claimKey === b.claimKey &&
    a.text === b.text &&
    a.citationIndex === b.citationIndex &&
    sameCitation(a.citation, b.citation)
  )
}

function archiveCorrection(
  key: string,
  previous: string,
  text: string,
  quote: string,
) {
  // No free-form public correction from an internal operator note. Use
  // the exact inspected sentence, or a numeric value present in that quote.
  if (text === previous || !text.trim()) return false
  if (key === 'amount')
    return (
      AMOUNT_TEXT_RE.test(text) &&
      Number(text) !== Number(previous) &&
      supportsClaim(key, text, quote)
    )
  return text === quote
}

async function project(
  ctx: QueryCtx,
  row: Row & { publishedAt: number },
  reviews: Head[],
  archive: Archive | null,
) {
  const notice: LegacyNotice = {
    publishedAt: row.publishedAt,
    state: 'review',
    notices: [],
  }
  const fields: ClaimStatus[] = []
  const definition = claims(row)
  const follow = archive && targetReader(ctx, row, archive, true)
  const kept: Head[] = []
  const values = new Set(definition.map((c) => c.key))
  const byClaim = new Map<string, Head[]>()
  for (const r of reviews) {
    const list = byClaim.get(r.claimKey)
    if (list) list.push(r)
    else byClaim.set(r.claimKey, [r])
  }
  // Removal of a previously reviewed field is itself a change. Never
  // report success because the affected field disappeared from the page.
  const removed = reviews
    .filter((r) => !values.has(r.claimKey) && r.kind !== 'revoked')
    .map((r) => r.claimKey)
  for (const field of definition) {
    const decisions = byClaim.get(field.key)
    const d = decisions?.at(0)
    if (!d) {
      fields.push({ ...field, state: 'unreviewed' })
      continue
    }
    let valid =
      !!archive &&
      d.digest === archive.digest &&
      d.receiptSlug === row.slug &&
      row.publishedAt === d.publishedAt &&
      d.documentId === row.documentId &&
      d.contentHash === archive.document.contentHash &&
      d.previous === field.text &&
      decisions!.length === 1 &&
      exactPassage(archive, d.source)
    if (valid && d.kind !== 'revoked') {
      if (d.target) {
        const inspected = await follow?.(d.target)
        const target = inspected && selectedClaim(inspected, d.target, field)
        valid =
          !!target && inspected.kind === d.kind && sameTarget(target, d.target)
      } else if (d.kind === 'correction') {
        valid = archiveCorrection(
          field.key,
          field.text,
          d.correctedText ?? '',
          d.source.citation.quote,
        )
      } else {
        valid =
          d.kind === 'archive' &&
          supportsClaim(field.key, field.text, d.source.citation.quote)
      }
    }
    fields.push({
      ...field,
      decisionId: d._id,
      state: valid ? d.kind : 'changed',
    })
    if (!valid) continue
    if (d.kind !== 'revoked') kept.push(d)
    if (
      d.kind === 'correction' ||
      d.kind === 'superseded' ||
      d.kind === 'revoked'
    ) {
      notice.notices.push({
        kind: d.kind,
        claimKey: d.claimKey,
        previous: d.previous,
        text:
          d.kind === 'revoked'
            ? 'The previous review was withdrawn. This claim is under review.'
            : (d.target?.text ?? d.correctedText!),
        reviewedAt: d.reviewedAt,
        citation:
          d.kind === 'revoked'
            ? d.source.citation
            : (d.target?.citation ?? d.source.citation),
      })
    }
  }
  const ready =
    reviews.length <= limit &&
    definition.length > 0 &&
    !removed.length &&
    kept.length === definition.length
  if (ready) {
    notice.state = kept.some((d) => d.kind === 'correction')
      ? 'correction'
      : kept.some((d) => d.kind === 'superseded')
        ? 'superseded'
        : kept.every((d) => d.kind === 'replacement')
          ? 'replacement'
          : 'archive'
    const first = kept[0].target
    if (
      notice.state === 'replacement' &&
      first?.exact &&
      kept.every(
        (d) =>
          d.target?.exact &&
          d.target.eventKey === first.eventKey &&
          d.target.draftId === first.draftId,
      )
    )
      notice.redirectEventKey = first.eventKey
  } else if (fields.some((f) => f.state === 'revoked')) notice.state = 'revoked'
  return { notice, claims: fields, removed, ready, reviewed: kept.length }
}

export async function legacyNotice(
  ctx: QueryCtx,
  row: Row,
): Promise<LegacyNotice | null> {
  if (!visible(row)) return null
  const [reviews, current] = await Promise.all([
    heads(ctx, row._id),
    ctx.db.get('receipts', row._id),
  ])
  if (!reviews.length || !visible(current)) return null
  return (
    await project(ctx, current, reviews, await inspectedArchive(ctx, current))
  ).notice
}

export async function legacyNoticeFor(
  ctx: QueryCtx,
  address: { receiptId: Id<'receipts'> } | { receiptSlug: string },
) {
  const row =
    'receiptId' in address
      ? await ctx.db.get('receipts', address.receiptId)
      : await published(ctx, address.receiptSlug)
  return row ? legacyNotice(ctx, row) : null
}

const inspected = v.object({
  receiptId,
  receiptSlug: v.string(),
  publishedAt: v.number(),
  digest: v.optional(v.string()),
  documentId: v.id('sourceDocuments'),
  url: v.optional(v.string()),
  contentHash: v.optional(v.string()),
  missingOriginal: v.boolean(),
  citations: v.array(storedCitation),
  claims: v.array(claimStatus),
  removed: v.array(v.string()),
  ready: v.boolean(),
  reviewed: v.number(),
  notice: legacyNoticeValidator,
})

export const inspect = internalQuery({
  args: { receiptId },
  returns: v.union(v.null(), inspected),
  handler: async (ctx, args) => {
    const row = await ctx.db.get('receipts', args.receiptId)
    if (!visible(row)) return null
    const [archive, reviews] = await Promise.all([
      inspectedArchive(ctx, row),
      heads(ctx, row._id),
    ])
    const result = await project(ctx, row, reviews, archive)
    return {
      receiptId: row._id,
      receiptSlug: row.slug,
      publishedAt: row.publishedAt,
      documentId: row.documentId,
      contentHash: archive?.document.contentHash,
      missingOriginal: archive?.missingOriginal ?? true,
      url: archive?.document.url,
      digest: archive?.digest,
      citations: row.citations,
      ...result,
    }
  },
})

const position = v.object({ segment: v.number(), offset: v.number() })

// The original citation may itself be wrong. Let the reviewer inspect
// the retained text on either reading without exposing it in public views.
export const inspectSource = internalQuery({
  args: {
    receiptId,
    expectedDigest: v.string(),
    reading: legacyPassage.fields.reading,
    cursor: v.optional(position),
  },
  returns: v.union(
    v.null(),
    position.extend({
      url: v.string(),
      pageOrSection: v.string(),
      text: v.string(),
      next: v.optional(position),
    }),
  ),
  handler: async (ctx, args) => {
    const row = await ctx.db.get('receipts', args.receiptId)
    if (!visible(row)) return null
    const archive = await inspectedArchive(ctx, row)
    if (!archive || archive.digest !== args.expectedDigest) return null
    const raw =
      args.reading === 'extracted'
        ? archive.document.extractedText
        : archive.document.reparsedText
    if (!raw) return null
    const segments = parseRecord(raw).segments.filter((s) => s.text.trim())
    const { segment, offset } = args.cursor ?? { segment: 0, offset: 0 }
    if (!Number.isSafeInteger(segment) || segment < 0) return null
    const page = segments.at(segment)
    if (
      !page ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset >= page.text.length
    )
      return null
    let end = Math.min(page.text.length, offset + 8000)
    if (
      end < page.text.length &&
      page.text.charCodeAt(end - 1) >= 0xd800 &&
      page.text.charCodeAt(end - 1) <= 0xdbff
    )
      end--
    return {
      url: archive.document.url,
      pageOrSection: page.locator,
      text: page.text.slice(offset, end),
      segment,
      offset,
      next:
        end < page.text.length
          ? { segment, offset: end }
          : segment + 1 < segments.length
            ? { segment: segment + 1, offset: 0 }
            : undefined,
    }
  },
})

export const inspectTarget = internalQuery({
  args: { receiptId, ...selection.fields },
  returns: v.union(
    v.null(),
    selection.extend({
      generation: v.string(),
      originalEventKey: v.string(),
      eventKey: v.string(),
      matterKey: v.string(),
      versionKey: v.string(),
      contentHash: v.string(),
      digest: v.string(),
      kind: literals('replacement', 'superseded', 'correction'),
      claimKeys: v.array(v.string()),
      claims: v.array(claim),
      citations: v.array(storedCitation),
      exact: v.boolean(),
      headingCitationIndex: v.optional(v.number()),
    }),
  ),
  handler: async (ctx, args) => {
    const row = await ctx.db.get('receipts', args.receiptId)
    if (!visible(row)) return null
    const archive = await inspectedArchive(ctx, row)
    return archive ? inspectSelection(ctx, row, archive, args) : null
  },
})

const choice = v.object({
  claimKey: v.string(),
  previous: v.string(),
  kind,
  source: legacyPassage,
  priorId: v.optional(decisionId),
  correctedText: v.optional(v.string()),
  target: v.optional(
    selection.extend({
      digest: v.string(),
      claimKey: v.string(),
      text: v.string(),
      citationIndex: v.number(),
    }),
  ),
})

// Decisions are atomic, per-claim and edition-checked. No operation
// accepts a wildcard set of claims or copies decisions between old URLs.
export const decide = internalMutation({
  args: {
    receiptId,
    expectedDigest: v.string(),
    ...owner,
    decisions: v.array(choice),
  },
  returns: v.array(decisionId),
  handler: async (ctx, args) => {
    reviewer(args)
    const row = await ctx.db.get('receipts', args.receiptId)
    if (!visible(row)) throw new Error('Inspect the published receipt first.')
    const [archive, previous] = await Promise.all([
      inspectedArchive(ctx, row),
      heads(ctx, row._id),
    ])
    if (!archive || archive.digest !== args.expectedDigest)
      throw new Error(
        'The source or published receipt changed. Inspect it again.',
      )
    const fields = new Map(claims(row).map((c) => [c.key, c]))
    const priorByKey = new Map(previous.map((p) => [p.claimKey, p]))
    const resolve = targetReader(ctx, row, archive)
    if (
      !args.decisions.length ||
      args.decisions.length > limit ||
      new Set(args.decisions.map((d) => d.claimKey)).size !==
        args.decisions.length ||
      previous.length > limit
    )
      throw new Error('Select each published claim once, up to 32 at a time.')
    const ids: Id<'historyLegacyDecisions'>[] = []
    const reviewedAt = Date.now()
    const trimmedReviewer = args.reviewer.trim()
    const trimmedReason = args.reason.trim()
    for (const d of args.decisions) {
      const field = fields.get(d.claimKey)
      if (
        !field ||
        field.text !== d.previous ||
        !exactPassage(archive, d.source)
      )
        throw new Error(
          'Inspect the exact claim, archived reading, page and unique quotation.',
        )
      const prior = priorByKey.get(d.claimKey)
      let target: Target | undefined
      if (d.target) {
        const candidate = await resolve(d.target)
        if (
          !candidate ||
          candidate.kind !== d.kind ||
          d.correctedText !== undefined
        )
          throw new Error(
            'Use the approved replacement, update or correction on this event.',
          )
        const checked = selectedClaim(candidate, d.target, field)
        if (!checked)
          throw new Error(
            'Review this exact target claim, edition and citation.',
          )
        target = checked
      } else if (d.kind === 'correction') {
        if (
          !archiveCorrection(
            d.claimKey,
            d.previous,
            d.correctedText ?? '',
            d.source.citation.quote,
          )
        )
          throw new Error(
            'Cite the corrected figure or the exact corrected passage.',
          )
      } else if (
        d.kind !== 'archive' ||
        d.correctedText !== undefined ||
        !supportsClaim(field.key, field.text, d.source.citation.quote)
      ) {
        throw new Error(
          'Retain a claim only with supporting archive evidence. A replacement needs a reviewed target.',
        )
      }
      if (prior && prior.kind !== 'revoked') {
        if (
          prior.kind === d.kind &&
          prior.digest === archive.digest &&
          prior.previous === d.previous &&
          prior.priorId === d.priorId &&
          prior.correctedText === d.correctedText &&
          prior.reviewer === trimmedReviewer &&
          prior.reason === trimmedReason &&
          prior.source.reading === d.source.reading &&
          prior.source.citation.quote === d.source.citation.quote &&
          prior.source.citation.pageOrSection ===
            d.source.citation.pageOrSection &&
          (!target
            ? !prior.target
            : prior.target && sameTarget(prior.target, target))
        ) {
          ids.push(prior._id)
          continue
        }
        throw new Error(
          'Revoke the earlier decision before changing this claim.',
        )
      }
      if (prior?._id !== d.priorId)
        throw new Error('Inspect the current revocation before deciding again.')
      if (prior)
        await ctx.db.patch('historyLegacyDecisions', prior._id, {
          current: false,
        })
      ids.push(
        await ctx.db.insert('historyLegacyDecisions', {
          receiptId: row._id,
          receiptSlug: row.slug,
          publishedAt: row.publishedAt,
          documentId: row.documentId,
          contentHash: archive.document.contentHash,
          digest: archive.digest,
          claimKey: field.key,
          previous: field.text,
          kind: d.kind,
          source: d.source,
          current: true,
          priorId: prior?._id,
          correctedText: d.correctedText,
          target,
          reviewedAt,
          reviewer: trimmedReviewer,
          reason: trimmedReason,
        }),
      )
    }
    return ids
  },
})

export const revoke = internalMutation({
  args: { ...owner, decisionId },
  returns: decisionId,
  handler: async (ctx, args) => {
    reviewer(args)
    const d = await ctx.db.get('historyLegacyDecisions', args.decisionId)
    if (!d || d.kind === 'revoked')
      throw new Error('Choose an existing claim decision.')
    if (!d.current) {
      const next = (await heads(ctx, d.receiptId)).find(
        (r) => r.priorId === args.decisionId && r.kind === 'revoked',
      )
      if (next) return next._id
      throw new Error('Choose the current decision for this claim.')
    }
    await ctx.db.patch('historyLegacyDecisions', d._id, { current: false })
    return ctx.db.insert('historyLegacyDecisions', {
      receiptId: d.receiptId,
      receiptSlug: d.receiptSlug,
      publishedAt: d.publishedAt,
      documentId: d.documentId,
      contentHash: d.contentHash,
      digest: d.digest,
      claimKey: d.claimKey,
      previous: d.previous,
      source: d.source,
      kind: 'revoked',
      current: true,
      priorId: d._id,
      reviewer: args.reviewer.trim(),
      reason: args.reason.trim(),
      reviewedAt: Date.now(),
    })
  },
})

export const history = internalQuery({
  args: {
    receiptId,
    claimKey: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(schema.doc('historyLegacyDecisions')),
  handler: async (ctx, { receiptId: id, claimKey, paginationOpts }) => {
    const rows = ctx.db.query('historyLegacyDecisions')
    const indexed =
      claimKey === undefined
        ? rows.withIndex('by_receiptId_and_reviewedAt', (q) =>
            q.eq('receiptId', id),
          )
        : rows.withIndex('by_receiptId_and_claimKey_and_reviewedAt', (q) =>
            q.eq('receiptId', id).eq('claimKey', claimKey),
          )
    return indexed.order('desc').paginate({
      ...paginationOpts,
      numItems: Math.min(32, paginationOpts.numItems),
    })
  },
})

// A later candidate correction must not be hidden by an earlier
// archive-only decision. An owner can resolve a change once for all
// generations, but each affected receipt needs its own review.
async function unresolvedLinks(
  ctx: QueryCtx,
  generation: string,
  mapped: Awaited<ReturnType<typeof assessLegacy>>,
  reviews: Head[],
  fields: ClaimStatus[],
) {
  const fieldStateById = new Map(fields.map((f) => [f.decisionId, f.state]))
  const valid = reviews.filter((d) => fieldStateById.get(d._id) === d.kind)
  const blocked = new Set<string>()
  const linkIds = [...mapped.matches.map((m) => m.linkId), ...mapped.conflicts]
  const conflictSet = new Set(mapped.conflicts)
  const fetchedLinks = await Promise.all(linkIds.map((id) => ctx.db.get('historyLegacy', id)))
  for (let i = 0; i < linkIds.length; i++) {
    const id = linkIds[i]
    const link = fetchedLinks[i]
    if (!link) continue
    const event = await getEvent(ctx, generation, link.eventKey)
    const [latest, matter] = event
      ? await Promise.all([
          event.supersededBy ? getEvent(ctx, generation, event.supersededBy) : Promise.resolve(null),
          getMatter(ctx, generation, event.matterKey),
        ])
      : [null, null]
    if (!latest && !conflictSet.has(id)) continue
    const change = latest && latest.change === 'correction' ? 'correction' : 'superseded'
    const linkClaims = new Set(link.claimKeys)
    const reviewed =
      event &&
      latest &&
      !latest.hold &&
      !event.hold &&
      matter &&
      !matter.hold &&
      latest.supersedes === event.eventKey &&
      valid.find(
        (d) =>
          d.kind === change &&
          d.target?.originalEventKey === event.eventKey &&
          d.target.eventKey === latest.eventKey &&
          linkClaims.has(d.claimKey),
      )
    if (!reviewed || !reviewed.target) {
      for (const key of link.claimKeys) blocked.add(key)
      continue
    }
    // The replacement may repeat some claims verbatim. Retained history
    // is acceptable there. A changed value needs its own explicit notice.
    const draft = await ctx.db.get('pipelineDrafts', reviewed.target.draftId)
    const compared = new Map((draft ? claims(draft.receipt) : []).map((c) => [c.key, c]))
    for (const d of valid) {
      if (!linkClaims.has(d.claimKey)) continue
      const proposed = compared.get(d.claimKey)
      if (
        proposed &&
        proposed.text !== d.previous &&
        (d.kind !== change ||
          d.target?.eventKey !== reviewed.target.eventKey ||
          d.target.originalEventKey !== reviewed.target.originalEventKey ||
          d.target.claimKey !== d.claimKey ||
          d.target.text !== proposed.text)
      )
        blocked.add(d.claimKey)
    }
  }
  for (const d of valid) {
    if (
      d.kind === 'replacement' &&
      !mapped.matches.some(
        (m) =>
          m.eventKey === d.target?.eventKey && m.claimKeys.includes(d.claimKey),
      )
    )
      blocked.add(d.claimKey)
  }
  return blocked
}

const auditRow = v.object({
  receiptId,
  receiptSlug: v.string(),
  publishedAt: v.number(),
  state: disposition,
  mapping: literals('unlinked', 'partial', 'linked', 'conflict'),
  claims: v.array(claimStatus),
  removed: v.array(v.string()),
  ready: v.boolean(),
})
const totals = v.object({
  receipts: v.number(),
  claims: v.number(),
  reviewed: v.number(),
  unresolved: v.number(),
  blockedReceipts: v.number(),
  readyReceipts: v.number(),
})

// Page the publication index, including records that have no click,
// follow or candidate link. Archive documents can each approach 1 MiB.
export const audit = internalQuery({
  args: { generation: v.string(), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(auditRow).extend({ totals }),
  handler: async (ctx, { generation, paginationOpts }) => {
    const cursor = await ctx.db
      .query('receipts')
      .withIndex('by_reviewState_and_jurisdictionSlug_and_publishedAt', (q) =>
        q.eq('reviewState', 'verified'),
      )
      .paginate({
        ...paginationOpts,
        numItems: Math.min(2, paginationOpts.numItems),
      })
    const page: Infer<typeof auditRow>[] = []
    const counts = {
      receipts: 0,
      claims: 0,
      reviewed: 0,
      unresolved: 0,
      blockedReceipts: 0,
      readyReceipts: 0,
    }
    for (const row of cursor.page) {
      if (!visible(row)) continue
      const [reviews, mapped] = await Promise.all([
        heads(ctx, row._id),
        assessLegacy(ctx, generation, row),
      ])
      const status = await project(
        ctx,
        row,
        reviews,
        reviews.length ? await inspectedArchive(ctx, row) : null,
      )
      const blocked = await unresolvedLinks(
        ctx,
        generation,
        mapped,
        reviews,
        status.claims,
      )
      const ready = status.ready && !blocked.size
      const considered = status.claims.map((field) =>
        blocked.has(field.key) &&
        field.state !== 'unreviewed' &&
        field.state !== 'revoked'
          ? { ...field, state: 'changed' as const }
          : field,
      )
      const reviewed = considered.filter((field) => !UNRESOLVED_STATES.has(field.state)).length
      page.push({
        receiptId: row._id,
        receiptSlug: row.slug,
        publishedAt: row.publishedAt,
        state: blocked.size ? 'review' : status.notice.state,
        mapping: mapped.state,
        claims: considered,
        removed: status.removed,
        ready,
      })
      counts.receipts++
      counts.claims += status.claims.length
      counts.reviewed += reviewed
      counts.unresolved += status.claims.length - reviewed
      if (ready) counts.readyReceipts++
      else counts.blockedReceipts++
    }
    return { ...cursor, page, totals: counts }
  },
})
