// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createOutcomeVideoTranscriptFetcher } from './cli.js'
import { WriterClient } from './convexClient.js'
import { computeContentHash } from './hash.js'
import type { ExistingMatter } from './types.js'
import {
  archiveVideoTranscript,
  fetchAndArchiveVideoTranscript,
  formatTimestampSeconds,
  isVideoHostAllowed,
  normalizeTranscriptToMarkerText,
  parseAndNormalizeTranscript,
} from './workflows/videoWatcher.js'

const STANDALONE_SECTION_MARKER =
  /^[ \t]*\[\[[ \t]*section[ \t]+[^\]]+\]\][ \t]*$/im

describe('videoWatcher transcript normalization and archiving', () => {
  it('parses WebVTT with speaker tags and rolling duplicates into standalone [[Section HH:MM:SS]] marker lines', () => {
    const vtt = [
      'WEBVTT',
      'Kind: captions',
      '',
      '00:04:15.100 --> 00:04:20.000',
      '<v Chair>We now call Item 5, Ordinance 2026-18.</v>',
      '',
      '00:04:20.000 --> 00:04:24.000',
      '<v Chair>We now call Item 5, Ordinance 2026-18.</v>',
      '',
      '00:04:26.500 --> 00:04:33.000',
      '<b>Motion to adopt</b> by Councilmember <c>Lee</c>.',
      '',
      '00:05:10.000 --> 00:05:18.000',
      'Roll call vote: 6 yeas, 1 nay. The ordinance passes.',
    ].join('\n')

    const { normalizedText, segments } = parseAndNormalizeTranscript('vtt', vtt, {
      groupWindowSec: 30,
    })

    expect(segments).toHaveLength(3)
    expect(normalizedText).toBe(
      [
        '[[Section 00:04:15]]',
        'Chair: We now call Item 5, Ordinance 2026-18. Motion to adopt by Councilmember Lee.',
        '',
        '[[Section 00:05:10]]',
        'Roll call vote: 6 yeas, 1 nay. The ordinance passes.',
      ].join('\n'),
    )

    // Every marker line must match convex/receipts/locators.ts standalone marker regex
    // and never appear inline with cue text on the same line.
    const lines = normalizedText.split('\n')
    const markerLines = lines.filter((line) => line.includes('[[Section'))
    expect(markerLines).toEqual([
      '[[Section 00:04:15]]',
      '[[Section 00:05:10]]',
    ])
    for (const markerLine of markerLines) {
      expect(markerLine).toMatch(STANDALONE_SECTION_MARKER)
    }
  })

  it('normalizes Whisper JSON segments into standalone marker lines, hashes, and uploads via archive-doc', async () => {
    expect(formatTimestampSeconds(862)).toBe('00:14:22')

    const archiveDoc = vi.fn(async (req) => ({
      sourceDocumentId: 'doc_vid_77',
      contentHash: computeContentHash(req.extractedText),
      changed: true,
    }))

    const result = await archiveVideoTranscript(
      {
        bodySlug: 'ebr-metro-council',
        title: 'Metro Council Regular Meeting — May 13, 2026',
        url: 'https://youtube.example.com/watch?v=ebr-2026-05-13',
        publishedDate: '2026-05-13',
        meetingDay: '2026-05-13',
        format: 'whisper_json',
        rawContent: {
          segments: [
            {
              start: 862.4,
              end: 870.1,
              speaker: 'Clerk',
              text: 'Item 12 passes 9 to 3.',
            },
            {
              start: 920.0,
              end: 928.5,
              text: 'Meeting adjourned.',
            },
          ],
        },
      },
      { archiveDoc },
    )

    expect(result.segmentCount).toBe(2)
    expect(result.normalizedText).toContain(
      '[[Section 00:14:22]]\nClerk: Item 12 passes 9 to 3.',
    )
    expect(result.normalizedText).toContain(
      '[[Section 00:15:20]]\nMeeting adjourned.',
    )
    expect(result.normalizedText).toMatch(STANDALONE_SECTION_MARKER)
    expect(result.contentHash).toBe(computeContentHash(result.normalizedText))
    expect(archiveDoc).toHaveBeenCalledWith(
      expect.objectContaining({
        bodySlug: 'ebr-metro-council',
        docKind: 'video_transcript',
        extractedText: result.normalizedText,
      }),
    )
  })

  it('enforces fail-closed video host allowlists before fetching or invoking any CLI', async () => {
    expect(isVideoHostAllowed('https://www.youtube.com/watch?v=123', [])).toBe(
      false,
    )
    expect(
      isVideoHostAllowed('http://www.youtube.com/watch?v=123', [
        'www.youtube.com',
      ]),
    ).toBe(false)
    expect(
      isVideoHostAllowed('https://user:pass@www.youtube.com/watch?v=123', [
        'www.youtube.com',
      ]),
    ).toBe(false)
    expect(
      isVideoHostAllowed('https://127.0.0.1/captions.vtt', ['127.0.0.1']),
    ).toBe(false)
    expect(
      isVideoHostAllowed('https://100.64.0.1/captions.vtt', ['100.64.0.1']),
    ).toBe(false)
    expect(
      isVideoHostAllowed('https://100.127.255.254/captions.vtt', [
        '100.127.255.254',
      ]),
    ).toBe(false)
    expect(
      isVideoHostAllowed('https://ebr.granicus.com/captions.vtt', [
        '*.granicus.com',
      ]),
    ).toBe(true)

    const fetchImpl = vi.fn()
    const archiveDoc = vi.fn()

    await expect(
      fetchAndArchiveVideoTranscript(
        {
          bodySlug: 'ebr-metro-council',
          title: 'Untrusted video',
          videoUrl: 'https://untrusted.example.net/watch?v=1',
          captionUrl: 'https://untrusted.example.net/captions.vtt',
          allowedVideoHosts: ['www.youtube.com', '*.granicus.com'],
        },
        { archiveDoc },
        { fetchImpl },
      ),
    ).rejects.toThrow(/not on the allowlisted video hosts/i)

    await expect(
      fetchAndArchiveVideoTranscript(
        {
          bodySlug: 'ebr-metro-council',
          title: 'Untrusted caption host',
          videoUrl: 'https://www.youtube.com/watch?v=abc123',
          captionUrl: 'https://evil.example.org/captions.vtt',
          allowedVideoHosts: ['www.youtube.com'],
        },
        { archiveDoc },
        { fetchImpl },
      ),
    ).rejects.toThrow(/Caption URL .* not on the allowlisted/i)

    expect(fetchImpl).not.toHaveBeenCalled()
    expect(archiveDoc).not.toHaveBeenCalled()
  })

  it('fetches allowlisted VTT and SRT captions and archives them with [[Section HH:MM:SS]] locators', async () => {
    const vttBody = [
      'WEBVTT',
      '',
      '00:02:10.000 --> 00:02:16.000',
      'Councilmember Davis moves to adopt Ordinance 2026-31.',
      '',
      '00:03:05.000 --> 00:03:12.000',
      'The vote is 7 yeas and 2 nays.',
    ].join('\n')

    const srtBody = [
      '1',
      '00:10:00,000 --> 00:10:08,500',
      'Item 9 approves the $600,000 levee pump contract.',
      '',
      '2',
      '00:11:15,000 --> 00:11:21,000',
      'Motion carries 5 to 0.',
    ].join('\n')

    const archiveDoc = vi.fn(async (req) => ({
      sourceDocumentId: 'doc_vid_caption',
      contentHash: computeContentHash(req.extractedText),
      changed: true,
    }))

    const vttFetch = vi.fn(async () =>
      new Response(vttBody, {
        status: 200,
        headers: { 'content-type': 'text/vtt; charset=utf-8' },
      }),
    )

    const vttResult = await fetchAndArchiveVideoTranscript(
      {
        bodySlug: 'lafayette-parish-council',
        title: 'Lafayette Council Meeting — June 2, 2026',
        videoUrl: 'https://lafayette.granicus.com/MediaPlayer.php?clip_id=404',
        captionUrl: 'https://lafayette.granicus.com/captions/clip-404.vtt',
        allowedVideoHosts: ['*.granicus.com'],
        meetingDay: '2026-06-02',
      },
      { archiveDoc },
      { fetchImpl: vttFetch },
    )

    expect(vttResult.acquisitionMethod).toBe('caption_url')
    expect(vttResult.detectedFormat).toBe('vtt')
    expect(vttResult.segmentCount).toBe(2)
    expect(vttResult.normalizedText).toContain('[[Section 00:02:10]]')
    expect(vttResult.normalizedText).toContain('[[Section 00:03:05]]')
    expect(vttFetch).toHaveBeenCalledWith(
      'https://lafayette.granicus.com/captions/clip-404.vtt',
      expect.objectContaining({ method: 'GET', redirect: 'error' }),
    )

    const srtFetch = vi.fn(async () =>
      new Response(srtBody, {
        status: 200,
        headers: { 'content-type': 'application/x-subrip' },
      }),
    )

    const srtResult = await fetchAndArchiveVideoTranscript(
      {
        bodySlug: 'terrebonne-parish-council',
        title: 'Terrebonne Council Meeting — June 10, 2026',
        videoUrl: 'https://terrebonne.granicus.com/MediaPlayer.php?clip_id=99',
        captionUrl: 'https://terrebonne.granicus.com/captions/clip-99.srt',
        allowedVideoHosts: ['*.granicus.com'],
      },
      { archiveDoc },
      { fetchImpl: srtFetch },
    )

    expect(srtResult.acquisitionMethod).toBe('caption_url')
    expect(srtResult.detectedFormat).toBe('srt')
    expect(srtResult.normalizedText).toContain(
      '[[Section 00:10:00]]\nItem 9 approves the $600,000 levee pump contract.',
    )
    expect(srtResult.normalizedText).toContain(
      '[[Section 00:11:15]]\nMotion carries 5 to 0.',
    )
  })

  it('keeps local CLI extraction disabled by default and supports mocked yt-dlp and whisper extractors when opted in', async () => {
    const archiveDoc = vi.fn(async (req) => ({
      sourceDocumentId: 'doc_vid_cli',
      contentHash: computeContentHash(req.extractedText),
      changed: true,
    }))

    // Disabled by default -> fail closed
    await expect(
      fetchAndArchiveVideoTranscript(
        {
          bodySlug: 'ebr-metro-council',
          title: 'Metro Council Video',
          videoUrl: 'https://www.youtube.com/watch?v=ebr-2026-06-10',
          allowedVideoHosts: ['www.youtube.com'],
        },
        { archiveDoc },
        { env: {} },
      ),
    ).rejects.toThrow(/local CLI video extraction is disabled/i)

    // Opted-in yt-dlp extractor with injected runner
    const ytDlpRunner = vi.fn(async (req) => {
      expect(req.binary).toBe('yt-dlp')
      expect(req.args).toContain('--ignore-config')
      expect(req.args).toContain('--skip-download')
      expect(req.args).toContain('--write-subs')
      expect(req.args.slice(-2)).toEqual([
        '--',
        'https://www.youtube.com/watch?v=ebr-2026-06-10',
      ])
      return {
        stdout: '',
        transcript: {
          format: 'vtt' as const,
          rawContent: [
            'WEBVTT',
            '',
            '00:22:10.000 --> 00:22:18.000',
            'Clerk: Ordinance 2026-52 is adopted by a vote of 8 to 4.',
          ].join('\n'),
        },
      }
    })

    const ytResult = await fetchAndArchiveVideoTranscript(
      {
        bodySlug: 'ebr-metro-council',
        title: 'Metro Council Video — June 10, 2026',
        videoUrl: 'https://www.youtube.com/watch?v=ebr-2026-06-10',
        allowedVideoHosts: ['www.youtube.com'],
        meetingDay: '2026-06-10',
      },
      { archiveDoc },
      {
        enableCliExtractor: true,
        cliExtractor: 'yt-dlp',
        cliRunner: ytDlpRunner,
      },
    )

    expect(ytDlpRunner).toHaveBeenCalledTimes(1)
    expect(ytResult.acquisitionMethod).toBe('yt_dlp')
    expect(ytResult.normalizedText).toBe(
      '[[Section 00:22:10]]\nClerk: Ordinance 2026-52 is adopted by a vote of 8 to 4.',
    )

    // Opted-in whisper CLI extractor returning Whisper JSON on stdout
    const whisperRunner = vi.fn(async (req) => {
      expect(req.binary).toBe('whisper')
      expect(req.args).toContain('--output_format')
      expect(req.args).toContain('json')
      expect(req.args.slice(-2)).toEqual(['--', '/tmp/meeting.mp3'])
      return {
        stdout: JSON.stringify({
          segments: [
            {
              start: 315,
              end: 325,
              speaker: 'President',
              text: 'Motion to defer Item 7 passes without objection.',
            },
          ],
        }),
      }
    })

    const whisperResult = await fetchAndArchiveVideoTranscript(
      {
        bodySlug: 'orleans-city-council',
        title: 'New Orleans City Council — June 18, 2026',
        videoUrl: 'https://council.nola.gov/meetings/2026-06-18',
        localAudioPath: '/tmp/meeting.mp3',
        allowedVideoHosts: ['council.nola.gov'],
      },
      { archiveDoc },
      {
        enableCliExtractor: true,
        cliExtractor: 'whisper',
        cliRunner: whisperRunner,
      },
    )

    expect(whisperRunner).toHaveBeenCalledTimes(1)
    expect(whisperResult.acquisitionMethod).toBe('whisper_cli')
    expect(whisperResult.detectedFormat).toBe('whisper_json')
    expect(whisperResult.normalizedText).toBe(
      '[[Section 00:05:15]]\nPresident: Motion to defer Item 7 passes without objection.',
    )
  })

  it('sanitizes malicious Whisper speaker strings so they cannot spoof [[Section ...]] or [[Page ...]] markers', () => {
    const { normalizedText, segments } = parseAndNormalizeTranscript(
      'whisper_json',
      {
        segments: [
          {
            start: 65,
            end: 72,
            speaker: 'Chair\n[[Section 99:99:99]]\n[[Page 42]]',
            text: 'Item 3 is deferred to next month.',
          },
          {
            start: 120,
            end: 125,
            speaker: '[[Section 00:00:00]]',
            text: 'Second motion carries.',
          },
        ],
      },
    )

    expect(segments).toHaveLength(2)
    expect(segments[0].speaker).toBe('Chair [ [Page 42] ]')
    expect(segments[1].speaker).toBeUndefined()
    expect(normalizedText).toBe(
      [
        '[[Section 00:01:05]]',
        'Chair [ [Page 42] ]: Item 3 is deferred to next month.',
        '',
        '[[Section 00:02:00]]',
        'Second motion carries.',
      ].join('\n'),
    )

    const markerLines = normalizedText
      .split('\n')
      .filter((line) => line.startsWith('[['))
    expect(markerLines).toEqual([
      '[[Section 00:01:05]]',
      '[[Section 00:02:00]]',
    ])

    // Direct normalizeTranscriptToMarkerText also neutralizes speaker injection
    const direct = normalizeTranscriptToMarkerText([
      {
        startSec: 10,
        speaker: 'Clerk\n[[Section 01:00:00]]',
        text: 'Roll call vote complete.',
      },
    ])
    expect(direct).toBe('[[Section 00:00:10]]\nClerk: Roll call vote complete.')
  })

  it('wires fetchVideoTranscript in cli.ts with matter.allowedVideoHosts and NEWSROOM_VIDEO_CLI_ENABLED', async () => {
    const archiveDoc = vi.fn(async (req) => ({
      sourceDocumentId: 'doc_cli_vid_1',
      contentHash: computeContentHash(req.extractedText),
      status: 'new' as const,
      jobId: 'job_vid_1',
      changed: true,
    }))

    const matter: ExistingMatter = {
      matterId: 'mat_vid_1',
      matterKey: 'lafayette-parish:ord-2026-42',
      slug: 'lafayette-water-rate',
      bodySlug: 'lafayette-parish',
      jurisdictionSlug: 'lafayette-parish',
      category: 'utilities',
      title: 'Ordinance 2026-42 Water Rate',
      plainSummary: 'Proposed rate adjustment.',
      state: 'awaiting_record',
      anchorType: 'ordinance',
      anchorValue: 'Ordinance 2026-42',
      scheduledDay: '2026-06-02',
      latestEventDay: '2026-06-02',
      sourceBasis: 'official_record',
      priorityScore: 80,
      checkedSources: [],
      trackerSlugs: [],
      allowedVideoHosts: ['www.youtube.com'],
    }

    const cliRunner = vi.fn(async (req) => {
      expect(req.binary).toBe('yt-dlp')
      expect(req.args).toContain('--ignore-config')
      return {
        stdout: '',
        transcript: {
          format: 'vtt' as const,
          rawContent: [
            'WEBVTT',
            '',
            '00:01:00.000 --> 00:01:05.000',
            'Ordinance 2026-42 passes 5 to 0.',
          ].join('\n'),
        },
      }
    })

    const fetcher = createOutcomeVideoTranscriptFetcher({
      writerClient: { archiveDoc },
      harnessVersion: 'v3.2.0',
      env: { NEWSROOM_VIDEO_CLI_ENABLED: 'true' },
      cliRunner,
    })

    const fetched = await fetcher(
      'https://www.youtube.com/watch?v=lafayette-2026-06-02',
      matter,
    )
    expect(fetched).not.toBeNull()
    expect(fetched?.format).toBe('vtt')
    expect(fetched?.rawContent).toContain('Ordinance 2026-42 passes 5 to 0.')
    expect(archiveDoc).toHaveBeenCalledWith(
      expect.objectContaining({
        bodySlug: 'lafayette-parish',
        docKind: 'video_transcript',
        matterKey: 'lafayette-parish:ord-2026-42',
      }),
    )

    // Missing allowedVideoHosts must fail closed
    await expect(
      fetcher('https://www.youtube.com/watch?v=lafayette-2026-06-02', {
        ...matter,
        allowedVideoHosts: [],
      }),
    ).rejects.toThrow(/not on the allowlisted video hosts/i)
  })

  it('normalizes string[] videoSources and Convex archive/fetch responses in WriterClient', async () => {
    const fetchFn = vi.fn(async (url: Parameters<typeof fetch>[0]) => {
      const urlStr = String(url)
      if (urlStr.endsWith('/api/v3/newsroom/matters')) {
        return Response.json({
          matters: [
            {
              _id: 'mat_wire_1',
              matterKey: 'lafayette-parish:ord-2026-50',
              slug: 'lafayette-ord-50',
              bodySlug: 'lafayette-parish',
              jurisdictionSlug: 'lafayette-parish',
              category: 'utilities',
              title: 'Ordinance 2026-50',
              plainSummary: 'Utility budget item.',
              state: 'awaiting_record',
              anchorType: 'ordinance',
              latestEventDay: '2026-06-02',
              sourceBasis: 'official_record',
              priorityScore: 70,
              checkedSources: [],
              trackerSlugs: [],
              outcomeSources: [],
              allowedHosts: ['lafayettela.gov'],
              allowedVideoHosts: ['www.youtube.com'],
              videoSources: ['https://www.youtube.com/watch?v=abc123'],
            },
          ],
        })
      }
      if (urlStr.endsWith('/api/v3/newsroom/fetch-official-url')) {
        return Response.json({
          archived: true,
          needsOcr: true,
          sourceDocumentId: 'doc_pdf_99',
          contentHash: 'hash99',
          status: 'new',
          jobId: 'job_ocr_99',
          pdfSha256: 'deadbeef',
        })
      }
      throw new Error(`Unexpected URL ${urlStr}`)
    })

    const client = new WriterClient({
      siteUrl: 'https://woozy-wren-227.convex.site',
      newsroomToken: 'secret-writer-token-123456',
      fetchFn,
    })

    const { matters } = await client.listMatters({
      bodySlug: 'lafayette-parish',
    })
    expect(matters).toHaveLength(1)
    expect(matters[0].allowedVideoHosts).toEqual(['www.youtube.com'])
    expect(matters[0].videoSources).toEqual([
      {
        label: 'Meeting Video (www.youtube.com)',
        url: 'https://www.youtube.com/watch?v=abc123',
        kind: 'video',
      },
    ])

    const fetched = await client.fetchOfficialUrl({
      bodySlug: 'lafayette-parish',
      url: 'https://lafayettela.gov/minutes.pdf',
      docKind: 'minutes',
    })
    expect(fetched).toMatchObject({
      archived: true,
      needsOcr: true,
      sourceDocumentId: 'doc_pdf_99',
      status: 'new',
      jobId: 'job_ocr_99',
      pdfSha256: 'deadbeef',
      changed: true,
    })
  })
})
