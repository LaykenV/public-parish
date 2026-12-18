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
import { LIMITS, digest } from './v2-model-budget'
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

export async function preflight(packets: Packet[], runs: PriorRun[]) {
  const previous = rollup(runs)
  for (const packet of packets) {
    const prior = runs.some((run) =>
      run.events.some(
        (e) =>
          e.event === 'packet' &&
          (e.sha === packet.sha ||
            e.url === packet.url ||
            e.packet === packet.packet),
      ),
    )
    if (prior) throw new Error('PDF already processed in another comparison.')
  }
  return previous
}

// Acquire the shared lock before checking prior runs. A failed check cannot
// create a new journal. A crash leaves the lock in place for reconciliation.
export async function exclusive<T>(
  name: string | undefined,
  packets: Packet[],
  run: (journal: Journal, prior: Spend) => Promise<T & { totals: unknown }>,
  dir = modelDirectory,
) {
  validName(name)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const lock = join(dir, '.active')
  writeFileSync(lock, name, { flag: 'wx', mode: 0o600 })
  try {
    const prior = await preflight(packets, readRuns(dir))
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
