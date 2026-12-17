// A second pass through the local backend after the normal offline test
// has validated the five captured model replies against their exact inputs.
// No raw provider request, credential or unverified prompt goes to Convex.
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import type { ModelResult } from '../convex/pipeline/modelSchema'
import { fixtures } from './v2-read-fixtures'
import { READER_VERSION } from '../convex/pipeline/segments'

export type ReplayInput = {
  title: string
  url: string
  recordKind?: string
  sha: string
  meetingDay: string
  itemFingerprint: string
  evidenceDigest: string
  result: ModelResult
}
type Run = (command: string, args: unknown) => unknown
const generation = 'pilot-reviewed'
const day = '2026-12-17'
const sha = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')
type Page = {
  items: { slug: string; headline: string; decision: { matterKey: string } }[]
}
type Build = {
  digest: string
  state: string
  visible: number
  archived: number
  scanned: number
  problems: string[]
}
type Question = {
  targetType: string
  targetKey: string
  question: string
  cadence: string
  changes: string[]
}

export async function checkLocalRelease(options: {
  root: string
  files: string
  token: string
  verify: boolean
  run: Run
  upload: (
    generation: string,
    bytes: Uint8Array,
    type: string,
  ) => Promise<string>
}) {
  const { root, files, token, verify, run, upload } = options
  const manifest = readFileSync(join(root, '..', 'captured.json'))
  assert.equal(
    sha(manifest),
    readFileSync(join(root, '..', 'captured.sha256'), 'utf8').trim(),
  )
  const captures = JSON.parse(manifest.toString('utf8')) as ReplayInput[]
  const expected = [fixtures.council, fixtures.august, fixtures.december]
  assert.equal(captures.length, 5)
  const selected = new Set(captures.map((c) => c.result.verified[0].headline))
  assert.equal(selected.size, 5)
  const feed = () =>
    run('receipts/public:rankedFeed', { today: day, limit: 20 }) as Page
  const inspect = (slug: string) =>
    run('receipts/public:bySlug', { slug }) as {
      headline: string
      decision: { matterKey: string; question: string; archived: boolean }
      citations: { url: string; quote: string }[]
    }
  const reason =
    'Verify the local archive against the recorded council and commission items.'
  if (!verify) {
    run('pipeline/queue:start', {
      generation,
      mode: 'replay',
      sourceSlugs: ['lpsc', 'orleans-parish'],
      asOfDay: day,
    })
    for (const fixture of expected) {
      const group = captures.filter((c) => c.sha === fixture.digest)
      assert(group.length === 1 || group.length === 2)
      const { title, url, recordKind, meetingDay } = group[0]
      assert.equal(url, fixture.url)
      const bytes = readFileSync(join(files, fixture.name))
      assert.equal(sha(bytes), fixture.digest)
      const storageId = await upload(generation, bytes, 'application/pdf')
      const scanId = run('pipeline/archive:stage', {
        generation,
        listingKey: fixture.sourceSlug + ':0',
        document: { url, title, recordKind, meetingDay },
        raw: {
          digest: fixture.digest,
          storageId,
          bytes: bytes.length,
          contentType: 'application/pdf',
          finalUrl: url,
        },
      })
      assert.equal(run('pipeline/worker:step', { generation }), true)
      const jobs = run('isolatedDrill:defer', {
        scanId,
        readerVersion: READER_VERSION,
        digest: fixture.digest,
      }) as { jobId: string; fingerprint: string; digest: string }[]
      for (const capture of group) {
        assert.equal(capture.url, fixture.url)
        assert.equal(capture.result.verified.length, 1)
        assert.equal(capture.result.flagged.length, 0)
        const matches = jobs.filter(
          (j) =>
            j.fingerprint === capture.itemFingerprint &&
            j.digest === capture.evidenceDigest,
        )
        assert.equal(matches.length, 1)
        const jobId = matches[0].jobId
        run('isolatedDrill:prioritize', { jobId })
        const claim = run('pipeline/queue:claimNext', { generation }) as {
          jobId: string
        }
        assert.equal(claim.jobId, jobId)
        const args = { ...claim, result: capture.result }
        assert.equal(run('pipeline/results:accept', args), true)
        assert.equal(run('pipeline/results:accept', args), false)
      }
    }
    run('pipeline/queue:setState', { generation, state: 'paused' })
    let build = run('pipeline/releaseBuild:begin', {
      generation,
      rehearsal: true,
    }) as Build
    for (let step = 0; step < 12 && build.state === 'building'; step++) {
      assert.equal(feed().items.length, 0)
      build = run('pipeline/progress:build', {
        generation,
        digest: build.digest,
      }) as Build
    }
    assert.deepEqual(build.problems, [])
    assert.equal(build.state, 'ready')
    assert.equal(build.scanned, 5)
    assert.equal(build.visible + build.archived, 5)
    const activated = run('pipeline/release:activate', {
      generation,
      reason,
      epoch: 0,
      expectedDigest: build.digest,
    }) as { epoch: number; sender: string }
    assert.equal(activated.epoch, 1)
    assert.equal(activated.sender, 'paused')
  }
  const active = run('pipeline/release:current', {}) as {
    generation: string
    sender: string
    epoch: number
  }
  assert.equal(active.sender, 'paused')
  assert.equal(active.generation, generation)
  const fresh = feed().items
  assert(fresh.length >= 4)
  const all = run(
    '--inline-query',
    "return (await ctx.db.query('pipelinePublications').take(6)).map(r=>r.slug)",
  ) as string[]
  assert.equal(all.length, 5)
  for (const slug of all) {
    const record = inspect(slug)
    assert(selected.has(record.headline))
    const saved = captures.find(
      (c) => c.result.verified[0].headline === record.headline,
    )!
    assert(record.citations.some((c) => c.url === saved.url))
    assert.equal(slug, 'decision-' + record.decision.matterKey)
    if (!record.decision.archived) {
      const answer = run('ask:receiptContext', { slug }) as {
        recordText: string
        recordUrl: string
      }
      assert.equal(answer.recordUrl, saved.url)
      assert(answer.recordText.trim().length > 20)
    }
  }
  const matches = run('receipts/public:search', { text: 'Arts Council' }) as {
    slug: string
  }[]
  assert(matches.length)
  const receipt = inspect(matches[0].slug)
  assert(!receipt.decision.archived)
  const target = {
    targetType: 'matter',
    targetKey: receipt.decision.matterKey,
    changes: ['date', 'outcome', 'correction'],
  }
  if (!verify)
    run('email/management:addFollows', {
      token,
      targets: [target],
      cadence: 'both',
    })
  const checkFollow = () => {
    const view = run('email/management:view', { token }) as {
      state: string
      follows: Question[]
    }
    assert.equal(view.state, 'verified')
    assert.equal(view.follows.length, 2)
    const question = view.follows.find((f) => f.targetType === 'matter')
    assert(question)
    assert.equal(question.targetKey, target.targetKey)
    assert.equal(question.question, receipt.decision.question)
    assert.equal(question.cadence, 'both')
    assert.deepEqual(question.changes, target.changes)
    assert.equal(
      view.follows.find((f) => f.targetType === 'jurisdiction')?.cadence,
      'weekly',
    )
  }
  checkFollow()
  if (verify) {
    run('pipeline/release:rollback', {
      generation,
      epoch: active.epoch,
      reason,
    })
    checkFollow()
    assert.equal(feed().items.length, 0)
    for (const slug of all) assert.equal(inspect(slug).decision.archived, true)
  }
  console.log(
    'Verified five reviewed questions, isolated public reads, source context and a question follow.',
  )
}
