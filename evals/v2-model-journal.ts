import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { join } from 'node:path'
import type { Id } from '../convex/_generated/dataModel'
import { modelIdentity } from '../convex/pipeline/modelCalls'
import { sourceConfig } from '../convex/sources/registry'
import { LIMITS, ROLES, digest } from './v2-model-budget'
import type { Arm, Journal, Spend } from './v2-model-budget'
import { cache } from './v2-model-fixtures'
import type { Packet } from './v2-model-fixtures'

type Event = Record<string, unknown>
export type PriorRun = { name: string; events: Event[] }
export const modelDirectory = join(cache, 'models')

function validName(name?: string): asserts name is string {
  if (!name || !/^[a-z0-9-]{1,60}$/.test(name))
    throw new Error('Choose a unique V2_MODEL_COMPARISON_ID.')
}
export function readRuns(dir = modelDirectory): PriorRun[] {
  if (!existsSync(dir)) return []
  const runs = []
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith('.jsonl'))
    .sort()) {
    const name = file.slice(0, -6)
    validName(name)
    const lines = readFileSync(join(dir, file), 'utf8').trim()
    if (!lines) continue
    const events = lines.split('\n').map((line) => JSON.parse(line) as Event)
    runs.push({ name, events })
  }
  return runs
}

function unsafe(): never {
  throw new Error(
    'Unfinished, inconsistent or duplicate comparison journal. Reconcile charges before starting another run.',
  )
}

export function rollup(runs: PriorRun[]) {
  const spend: Spend = { item: 0, document: 0, packets: {} }
  const paid = new Set<string>()
  for (const { events } of runs) {
    const start = events.at(0),
      end = events.at(-1)
    if (
      start?.event !== 'start' ||
      end?.event !== 'finished' ||
      !isDeepStrictEqual(start.limits, LIMITS)
    )
      unsafe()
    const local = { document: 0, item: 0 }
    const counts = { document: 0, item: 0 }
    const packets = new Set<string>()
    let pending: Event | undefined
    let bill: Event | undefined
    let remote: string | undefined
    let sent = false
    for (const row of events) {
      const { packet, arm } = row
      switch (row.event) {
        case 'packet':
          if (
            typeof packet !== 'string' ||
            typeof row.sha !== 'string' ||
            packets.has(packet)
          )
            unsafe()
          packets.add(packet)
          break
        case 'intent':
          if (
            pending ||
            typeof packet !== 'string' ||
            !packets.has(packet) ||
            (arm !== 'item' && arm !== 'document')
          )
            unsafe()
          pending = row
          break
        case 'reserved':
          if (
            !pending ||
            remote ||
            typeof row.remote !== 'string' ||
            paid.has(row.remote)
          )
            unsafe()
          remote = row.remote
          break
        case 'sent':
          if (!remote || remote !== row.remote || sent) unsafe()
          sent = true
          break
        case 'settling':
          if (
            !pending ||
            !remote ||
            bill ||
            !sent ||
            row.remote !== remote ||
            row.outcome !== 'success' ||
            row.packet !== pending.packet ||
            row.micros !== pending.micros ||
            row.arm !== pending.arm ||
            row.role !== pending.role ||
            row.target !== pending.target ||
            typeof row.chargedMicros !== 'number' ||
            !Number.isSafeInteger(row.chargedMicros) ||
            row.chargedMicros < 0 ||
            typeof row.micros !== 'number' ||
            row.chargedMicros > row.micros
          )
            unsafe()
          bill = row
          break
        case 'settled': {
          if (!pending || !bill || !remote || row.remote !== remote) unsafe()
          const key = String(bill.packet)
          const path = bill.arm as Arm
          const charge = Number(bill.chargedMicros)
          counts[path]++
          local[path] += charge
          spend[path] += charge
          spend.packets[key] = (spend.packets[key] ?? 0) + charge
          if (
            spend.packets[key] > LIMITS.packetMicros ||
            spend[path] > LIMITS.armMicros
          )
            unsafe()
          paid.add(remote)
          pending = bill = remote = undefined
          sent = false
          break
        }
        case 'stop':
          unsafe()
      }
    }
    if (pending || !end.totals) unsafe()
    for (const arm of ['item', 'document'] as const) {
      const totals = (
        end.totals as Partial<
          Record<Arm, { calls: number; billedMicros: number }>
        >
      )[arm]
      if (totals?.billedMicros !== local[arm] || totals.calls !== counts[arm])
        unsafe()
    }
  }
  return spend
}

export async function preflight(
  packets: Packet[],
  runs: PriorRun[],
  first?: string,
) {
  const previous = rollup(runs)
  const source = runs.find((r) => r.name === first)
  const plaq =
    packets.length === 1 &&
    packets[0].packet === 'plaquemines' &&
    packets[0].items.length === 1 &&
    packets[0].items[0].id === 'PLAQ-26-353'
  const psc =
    packets.length === 2 &&
    packets.map((p) => p.packet).join(',') === 'lpsc-aug,lpsc-dec'
  if (first && (!source || (!plaq && !psc))) unsafe()
  for (const packet of packets) {
    const prior = runs.filter((run) =>
      run.events.some(
        (e) =>
          e.event === 'packet' &&
          (e.sha === packet.sha ||
            e.url === packet.url ||
            e.packet === packet.packet),
      ),
    )
    if (!first) {
      if (prior.length)
        throw new Error('PDF already processed in another comparison.')
      continue
    }
    if (!source) unsafe()
    if (plaq && source.events[0].experiment === 'plaq-cached-primary-8000') {
      const original = prior.find((r) => r !== source)
      const same = source.events.find((e) => e.event === 'packet')
      const intents = source.events.filter((e) => e.event === 'intent')
      const denied = source.events.filter((e) => e.event === 'blocked')
      const success = source.events.filter((e) => e.event === 'settling')
      const target = packet.items[0].id
      if (
        prior.length !== 2 ||
        !prior.includes(source) ||
        !original ||
        original.events[0].experiment !== 'comparison' ||
        same?.sha !== packet.sha ||
        same.url !== packet.url ||
        same.title !== packet.title ||
        same.readerVersion !== packet.readerVersion ||
        same.legacyDigest !== digest(packet.baseline.text) ||
        intents.length !== 1 ||
        intents[0].target !== target ||
        intents[0].role !== 'MODEL_PRIMARY' ||
        success.length !== 1 ||
        success[0].target !== target ||
        success[0].outcome !== 'success' ||
        success[0].role !== 'MODEL_PRIMARY' ||
        success[0].arm !== 'item' ||
        denied.length !== 1 ||
        denied[0].target !== target ||
        denied[0].role !== 'MODEL_PRIMARY' ||
        denied[0].reason !== 'single_extraction_limit' ||
        denied[0].purpose !== 'receipt_extraction' ||
        Number(denied[0].micros) + previous.packets[packet.packet] >
          LIMITS.packetMicros ||
        !source.events.some(
          (e) =>
            e.event === 'result' &&
            e.target === target &&
            e.disposition === 'blocked',
        )
      )
        unsafe()
      await preflight(
        packets,
        runs.filter((r) => r !== source),
        original.name,
      )
      continue
    }
    if (prior.length !== 1 || prior[0] !== source) unsafe()
    const { events } = source
    const match = events.find(
      (e) => e.event === 'packet' && e.packet === packet.packet,
    )
    if (
      match?.sha !== packet.sha ||
      match.url !== packet.url ||
      match.title !== packet.title ||
      match.readerVersion !== packet.readerVersion ||
      match.legacyDigest !== digest(packet.baseline.text) ||
      !isDeepStrictEqual(events[0].roles, ROLES)
    )
      unsafe()
    const config = sourceConfig(packet.sourceSlug)
    if (!config) unsafe()
    for (const item of packet.items) {
      const rows = events.filter(
        (e) =>
          e.packet === packet.packet &&
          e.target === item.id &&
          e.arm === 'item',
      )
      const success = rows.filter((e) => e.event === 'settling')
      const denied = rows.filter((e) => e.event === 'blocked')
      const identity = rows.find((e) => e.event === 'item')
      if (
        success.length !== 1 ||
        success[0].role !== 'MODEL_DECISION' ||
        success[0].outcome !== 'success' ||
        denied.length !== 1 ||
        denied[0].role !== 'MODEL_PRIMARY' ||
        denied[0].purpose !== 'receipt_extraction' ||
        denied[0].reason !== 'pilot_cap' ||
        Number(denied[0].micros) + previous.packets[packet.packet] <=
          LIMITS.packetMicros ||
        rows.find((e) => e.event === 'result')?.disposition !== 'blocked' ||
        !identity
      )
        unsafe()
      // This is an identity check only. No Convex call receives this placeholder ID.
      const current = await modelIdentity({
        generation: 'identity',
        jobId: 'offline' as Id<'pipelineJobs'>,
        claimToken: 'offline',
        itemKey: item.id,
        versionKey: packet.sha,
        sourceSlug: packet.sourceSlug,
        sourceName: config.name,
        sourceCategory: config.category,
        jurisdictionSlug: config.jurisdictionSlug,
        title: packet.title,
        url: packet.url,
        readerVersion: packet.readerVersion,
        recordKind: packet.recordKind,
        text: item.text,
        itemText: item.itemText,
        itemFingerprint: item.itemFingerprint,
      })
      for (const key of Object.keys(current) as Array<keyof typeof current>) {
        if (!isDeepStrictEqual(current[key], identity[key]))
          throw new Error(
            'First-pass evidence or model settings changed for ' + item.id,
          )
      }
    }
  }
  return previous
}

// Acquire the shared lock before checking prior runs. A failed check cannot
// create a new journal. A crash leaves the lock in place for reconciliation.
export async function exclusive<T>(
  name: string | undefined,
  packets: Packet[],
  first: string | undefined,
  run: (journal: Journal, prior: Spend) => Promise<T & { totals: unknown }>,
  dir = modelDirectory,
) {
  validName(name)
  if (first) validName(first)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const lock = join(dir, '.active')
  writeFileSync(lock, name, { flag: 'wx', mode: 0o600 })
  try {
    const prior = await preflight(packets, readRuns(dir), first)
    const output = join(dir, name + '.json')
    if (existsSync(output))
      throw new Error('This comparison name already has a report.')
    const fd = openSync(join(dir, name + '.jsonl'), 'wx', 0o600)
    const journal: Journal = (event) => {
      writeSync(fd, JSON.stringify({ at: Date.now(), ...event }) + '\n')
      fsyncSync(fd)
    }
    try {
      const report = await run(journal, prior)
      const contents = JSON.stringify(report, null, 2)
      writeFileSync(output, contents, { flag: 'wx', mode: 0o600, flush: true })
      journal({
        event: 'finished',
        totals: report.totals,
        reportDigest: digest(contents),
      })
      return report
    } finally {
      closeSync(fd)
    }
  } finally {
    unlinkSync(lock)
  }
}
