import type { Infer } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import { PARISH_SLUGS } from '../validators'
import { readMoney } from '../receipts/money'
import { appearsVerbatim } from '../receipts/quotes'
import type { moneyDetail } from './historySchema'
import type { deriveEvent } from './matterEvidence'

type Link = Doc<'historyLinks'>
type Suggestion = Omit<
  Link,
  '_id' | '_creationTime' | 'generation' | 'eventKey' | 'evidenceId' | 'bodyKey'
>

export function proceedingKey(
  bodyKey: string,
  scheme: string,
  value: string,
): string {
  return JSON.stringify([bodyKey, scheme, value])
}

const parishNames = new Map(
  PARISH_SLUGS.map((slug) => [slug.replaceAll('-', ' '), slug]),
)
const organization =
  /\b(?:[A-Z][\w'&.-]*\s+){0,4}[A-Z][\w'&.-]*,?\s+(?:Inc\.?|LLC|LLP|Corp\.?|Corporation|Ltd\.?)(?!\w)/g
const parish = /\b(?:(?:[A-Z][a-z]+|St\.)\s+){1,3}Parish\b/gi

// These are suggestions for the operator. Being named in a record does
// not establish a company's role or where a project's benefits apply.
export function suggestedLinks(
  event: Awaited<ReturnType<typeof deriveEvent>>,
): Suggestion[] {
  const links: Suggestion[] = event.ids.map((id) => ({
    relation: 'identifier',
    scheme: id.scheme,
    value: id.value,
    raw: id.raw,
    citationIndex: id.citationIndex,
    role: id.primary ? 'primary' : 'reference',
    state: id.primary && !event.hold ? 'verified' : 'candidate',
    proceedingKey: proceedingKey(event.bodyKey, id.scheme, id.value),
  }))
  for (const [citationIndex, { quote }] of event.citations.entries()) {
    if (
      citationIndex === event.headingCitationIndex ||
      citationIndex === event.rollCall?.citationIndex
    )
      continue
    const common = {
      citationIndex,
      role: 'mentioned',
      state: 'candidate',
    } as const
    for (const match of quote.matchAll(organization)) {
      const raw = match[0]
      links.push({
        ...common,
        relation: 'party',
        raw,
        scheme: 'name',
        value: raw.toLowerCase(),
      })
    }
    for (const match of quote.matchAll(parish)) {
      const words = match[0].split(/\s+/)
      while (words.length > 1) {
        const raw = words.join(' ')
        const slug = parishNames.get(raw.toLowerCase().replace('st. ', 'st '))
        if (slug) {
          links.push({
            ...common,
            relation: 'place',
            raw,
            scheme: 'parish',
            value: slug,
          })
          break
        }
        words.shift()
      }
    }
    for (const figure of readMoney(quote).figures) {
      // A rounded, combined, or badly signed amount remains evidence in
      // the quote. It is never a standalone amount available for addition.
      if (!appearsVerbatim(figure.text, quote)) continue
      const cents =
        !figure.pair &&
        figure.qualifier !== 'unknown' &&
        Number.isSafeInteger(figure.cents)
          ? figure.cents
          : undefined
      links.push({
        ...common,
        relation: 'money',
        raw: figure.text,
        scheme: 'USD',
        value: figure.text,
        money: {
          kind: 'unknown',
          currency: 'USD',
          cents,
          qualifier: figure.qualifier ?? undefined,
        },
      })
    }
  }
  return links
}

type MoneyGroup = Required<
  Pick<Infer<typeof moneyDetail>, 'kind' | 'scope' | 'period' | 'currency'>
>

// Calculation over an explicitly selected, completely reviewed set. Keep
// each contribution's evidence ID. Equal payments are separate obligations.
// Return no total for incomplete chains, mixed terms or duplicate heads.
export function reviewedTotal(links: Link[], group: MoneyGroup) {
  if (
    !links.length ||
    !group.period ||
    !group.scope ||
    ['unknown', 'request'].includes(group.kind)
  )
    return null
  const entries = new Map<Id<'historyLinks'>, Link>()
  const replaced = new Set<Id<'historyLinks'>>()
  for (const link of links) {
    const money = link.money
    if (
      link.generation !== links[0].generation ||
      link.state !== 'verified' ||
      link.relation !== 'money' ||
      !money ||
      !money.obligation ||
      money.kind !== group.kind ||
      money.scope !== group.scope ||
      money.period !== group.period ||
      !Number.isSafeInteger(money.cents) ||
      (money.qualifier &&
        !(money.qualifier === 'atMost' && group.kind === 'contract_ceiling'))
    )
      return null
    if (entries.has(link._id)) return null
    entries.set(link._id, link)
    if (money.replaces) {
      if (replaced.has(money.replaces)) return null
      replaced.add(money.replaces)
    }
  }
  const seen = new Set<Id<'historyLinks'>>()
  const obligations = new Set<string>()
  const contributions = []
  let cents = 0
  for (const link of links) {
    if (replaced.has(link._id)) continue
    const money = link.money!
    const obligation = money.obligation!
    if (obligations.has(obligation)) return null
    obligations.add(obligation)
    let revision: Link | undefined = link
    for (;;) {
      if (seen.has(revision._id) || revision.money?.obligation !== obligation)
        return null
      seen.add(revision._id)
      if (!revision.money.replaces) break
      revision = entries.get(revision.money.replaces)
      if (!revision) return null
    }
    cents += money.cents!
    if (!Number.isSafeInteger(cents)) return null
    contributions.push({
      obligation,
      cents: money.cents!,
      evidenceId: link.evidenceId,
      citationIndex: link.citationIndex,
    })
  }
  return seen.size === entries.size ? { ...group, cents, contributions } : null
}
