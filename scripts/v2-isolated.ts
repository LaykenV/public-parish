// Exercise the actual Convex runtime (including Node actions, indexes,
// storage and transaction limits) on an empty, local-only test instance.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs, parseEnv } from 'node:util'

import { candidateSources, listingInfo } from '../convex/pipeline/catalog'
import { readPacket, ocrFromArchive } from '../convex/pipeline/reading'
import { hash as digest } from './v2-evidence'
import { fixtures, docketFixtures } from './v2-read-fixtures'
import { checkLocalRelease } from './v2-release-fixture'
import type { Fixture } from './v2-read-fixtures'

const { values } = parseArgs({
  options: {
    instance: { type: 'string' },
    files: { type: 'string' },
    verify: { type: 'boolean' },
    dockets: { type: 'boolean' },
    scenario: { type: 'boolean' },
    captures: { type: 'boolean' },
    only: { type: 'string' },
    prefix: { type: 'string' },
  },
})
if (!values.instance || !values.files)
  throw new Error(
    'Pass a local --instance directory and a pinned --files directory.',
  )
const root = resolve(values.instance)
const prefix = values.prefix ?? 'dry-run'
assert(/^[a-z][a-z0-9-]{2,35}$/.test(prefix))
const envFile = join(root, 'admin.env')
const config = parseEnv(readFileSync(envFile, 'utf8'))
assert.deepEqual(Object.keys(config).sort(), [
  'CONVEX_SELF_HOSTED_ADMIN_KEY',
  'CONVEX_SELF_HOSTED_URL',
])
const origin = config.CONVEX_SELF_HOSTED_URL ?? ''
assert(/^http:\/\/127\.0\.0\.1:\d{4,5}$/.test(origin))
const cli = resolve('node_modules/.bin/convex')
const selected = Object.entries(
  values.dockets ? { ...fixtures, ...docketFixtures } : fixtures,
).filter(([name]) => !values.only || values.only.split(',').includes(name))
assert(selected.length > 0)
function run(command: string, args: unknown): unknown {
  try {
    const raw = execFileSync(
      cli,
      [
        'run',
        command,
        typeof args === 'string' ? args : JSON.stringify(args),
        '--env-file',
        envFile,
      ],
      {
        cwd: join(root, 'app'),
        encoding: 'utf8',
        timeout: 240_000,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH,
          TMPDIR: process.env.TMPDIR,
          HOME: join(root, 'home'),
          NO_COLOR: '1',
          CI: '1',
        },
      },
    ).trim()
    return raw ? JSON.parse(raw) : null
  } catch {
    throw new Error(
      'Local Convex check failed at ' +
        command +
        '. Inspect the private backend log.',
    )
  }
}
const query = (q: string) => run('--inline-query', q)
const isolation = () =>
  query(
    `const counts=[];for(const table of ['aiUsageLogs','sources','sourceDocuments','receipts','trackers','pipelineModelAttempts']){if(await ctx.db.query(table).first())counts.push(table)}return counts`,
  )
async function upload(generation: string, data: Uint8Array, type: string) {
  const signed = run('pipeline/archive:uploadUrl', { generation })
  assert(typeof signed === 'string' && new URL(signed).origin === origin)
  const response = await fetch(signed, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(60_000),
    headers: { 'Content-Type': type },
    body: new Blob([Uint8Array.from(data)]),
  })
  assert(response.ok)
  const { storageId } = await response.json()
  assert(typeof storageId === 'string')
  return storageId
}
type Inspection = {
  pages: number
  items: number
  ocr: number
  held: number
  archivedTemplates: number
  digest: string
  state: string
  complete: boolean
  accounted: number
  pageHashes: [number, string, string][]
  itemHashes: [number, string, string, string][]
  ocrUrl: string | null
  ocrDigest?: string
  fileUrl: string
}
async function check(name: string, fixture: Fixture) {
  const generation = prefix + '-' + name.toLowerCase()
  const file = join(values.files!, fixture.name)
  const bytes = readFileSync(file)
  assert.equal(digest(bytes), fixture.digest)
  const { sourceSlug, url } = fixture
  const original = query(
    `return Boolean(await ctx.db.query('pipelineGenerations').withIndex('by_generation',q=>q.eq('generation',${JSON.stringify(generation)})).unique())`,
  )
  if (!original) {
    assert(!values.verify, 'Missing generation on the restored instance.')
    run('pipeline/queue:start', {
      generation,
      sourceSlugs: [sourceSlug],
      mode: 'replay',
      asOfDay: '2026-12-17',
    })
    const storageId = await upload(generation, bytes, 'application/pdf')
    const ocrStorageId = fixture.scans
      ? await upload(
          generation,
          readFileSync(file + '.ocr.json'),
          'application/json',
        )
      : undefined
    run('pipeline/archive:stage', {
      generation,
      listingKey: sourceSlug + ':' + (name === 'budget' ? 1 : 0),
      document: {
        url,
        title: name === 'port' ? 'Port meeting minutes 703' : fixture.name,
      },
      raw: {
        digest: fixture.digest,
        storageId,
        bytes: bytes.length,
        contentType: 'application/pdf',
        finalUrl: url,
      },
      ocrStorageId,
    })
    assert.equal(run('pipeline/worker:step', { generation }), true)
  }
  const state = query(`
    const generation=${JSON.stringify(generation)};
    const row=await ctx.db.query('pipelineScans').withIndex('by_generation_and_startedAt',q=>q.eq('generation',generation)).unique();
    const version=await ctx.db.query('pipelineVersions').withIndex('by_generation_and_digest',q=>q.eq('generation',generation)).unique();
    const target=await ctx.db.get('pipelineTargets',version.targetId);
    if(!target.currentReadingId){
      const jobs=await ctx.db.query('pipelineJobs').withIndex('by_scanId_and_state',q=>q.eq('scanId',row._id)).take(2);
      return {state:jobs.map(j=>j.state+'/'+j.reason).join(',')};
    }
    const reading=await ctx.db.get('pipelineReadings',target.currentReadingId);
    if(!reading||reading.totalPages>550||reading.totalItems>500)throw new Error('Unexpected pilot size');
    const pages=await ctx.db.query('pipelinePages').withIndex('by_readingId_and_number',q=>q.eq('readingId',reading._id)).take(550);
    const items=await ctx.db.query('pipelineItems').withIndex('by_readingId_and_ordinal',q=>q.eq('readingId',reading._id)).take(500);
    const held=items.filter(i=>i.status==='held').length;
    return {state:reading.sealedAt?'inventoried':'unsealed',pages:pages.length,items:items.length,held,
      digest:version.digest,complete:reading.complete,
      ocr:pages.filter(p=>p.method==='ocr').length,
      archivedTemplates:items.filter(i=>i.status==='held' && i.disposition==='archived' && i.reason==='unfilled_vote_template').length,
      accounted:row.pending+row.archived+items.filter(i=>i.disposition==='held').length,
      pageHashes:pages.map(p=>[p.number,p.digest,p.method]),
      itemHashes:items.map(i=>[i.ordinal,i.digest,i.fingerprint,i.status]),
      ocrDigest:reading.ocrDigest,
      ocrUrl:reading.ocrStorageId?await ctx.storage.getUrl(reading.ocrStorageId):null,
      fileUrl:await ctx.storage.getUrl(version.storageId)}
  `) as Inspection
  assert.equal(state.state, 'inventoried', name + ' ' + state.state)
  assert.equal(state.pages, fixture.count)
  assert.equal(state.digest, fixture.digest)
  assert.equal(state.ocr, fixture.scans ?? 0)
  assert.equal(state.complete, !fixture.held)
  assert.equal(state.archivedTemplates, fixture.archivedTemplates ?? 0)
  const archive = fixture.scans ? readFileSync(file + '.ocr.json') : null
  const expected = await readPacket(Uint8Array.from(bytes), {
    sourceSlug,
    title: fixture.name,
    contentType: 'application/pdf',
    ocr: archive
      ? ocrFromArchive(bytes, JSON.parse(archive.toString('utf8')))
      : undefined,
    maxOcrPages: fixture.scans,
  })
  assert(state.items > 0)
  assert.deepEqual(
    state.pageHashes,
    expected.pages.map((p) => [p.number, p.digest, p.method]),
  )
  assert.deepEqual(
    state.itemHashes,
    expected.items.map((i) => [i.ordinal, i.digest, i.fingerprint, i.status]),
  )
  if (archive) {
    assert(state.ocrUrl && new URL(state.ocrUrl).origin === origin)
    assert.equal(state.ocrDigest, digest(archive))
    const response = await fetch(state.ocrUrl, {
      redirect: 'error',
      signal: AbortSignal.timeout(45_000),
    })
    assert(response.ok)
    assert.equal(
      digest(new Uint8Array(await response.arrayBuffer())),
      digest(archive),
    )
  } else assert.equal(state.ocrUrl, null)
  assert.equal(state.accounted, state.items)
  assert(new URL(state.fileUrl).origin === origin)
  const retained = await fetch(state.fileUrl, {
    redirect: 'error',
    signal: AbortSignal.timeout(45_000),
  })
  assert(retained.ok)
  assert.equal(
    digest(new Uint8Array(await retained.arrayBuffer())),
    fixture.digest,
  )
  console.log(
    generation,
    JSON.stringify({
      pages: state.pages,
      items: state.items,
      ocr: state.ocr,
      held: state.held,
      archivedTemplates: state.archivedTemplates,
    }),
  )
}
assert.deepEqual(isolation(), [])
for (const [name, fixture] of selected) await check(name, fixture)
assert.deepEqual(isolation(), [])
if (values.scenario) {
  const { token, unsubscribe } = JSON.parse(
    readFileSync(join(root, 'drill.json'), 'utf8'),
  )
  const counts = {
    sources: candidateSources.length,
    listings: candidateSources.flatMap(listingInfo).length,
  }
  if (!values.verify) {
    const start = run('pipeline/queue:start', {
      generation: 'launch-inventory',
      mode: 'backfill',
      allSources: true,
    })
    assert.deepEqual(start, { generation: 'launch-inventory', ...counts })
    const inventory = { generation: 'launch-inventory' }
    const { pass } = run('pipeline/backfill:begin', inventory) as {
      pass: number
    }
    const finished = run('pipeline/progress:inventory', {
      ...inventory,
      pass,
    }) as { scanned: number; completedAt: number }
    assert.ok(finished.completedAt)
    assert.equal(finished.scanned, 0)
    run('isolatedDrill:install', { token, unsubscribe })
    run('email/management:addFollows', {
      token,
      targets: [{ targetType: 'jurisdiction', targetKey: 'orleans-parish' }],
      cadence: 'both',
    })
    const view = run('email/management:view', { token }) as {
      follows: { followId: string }[]
    }
    assert.equal(view.follows.length, 1)
    run('email/management:setCadence', {
      token,
      followId: view.follows[0].followId,
      cadence: 'weekly',
    })
  }
  assert.equal(
    run('isolatedDrill:confirm', { stopped: false, ...counts }),
    true,
  )
  if (values.captures)
    await checkLocalRelease({
      root,
      files: values.files,
      token,
      verify: !!values.verify,
      run,
      upload,
    })
  assert.deepEqual(isolation(), [])
  if (values.verify) {
    const view = run('email/management:view', { token }) as {
      state: string
      follows: { cadence: string }[]
    }
    assert.equal(view.state, 'verified')
    if (!values.captures) assert.equal(view.follows[0].cadence, 'weekly')
    assert.equal(
      run('email/management:unsubscribeFromDelivery', { token: unsubscribe }),
      true,
    )
    assert.equal(
      run('email/management:unsubscribeFromDelivery', { token: unsubscribe }),
      true,
    )
    assert.equal(
      run('isolatedDrill:confirm', { stopped: true, ...counts }),
      true,
    )
  }
  console.log(
    'Verified the complete private listing inventory and synthetic email state.',
    JSON.stringify(counts),
  )
} else
  assert.equal(
    query(
      "return Boolean(await ctx.db.query('emailSubscribers').first()||await ctx.db.query('emailDeliveries').first())",
    ),
    false,
  )
console.log(
  'Verified originals, OCR, pages and items without publishing, calling a model or sending mail.',
)
