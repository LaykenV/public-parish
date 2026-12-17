// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import records from '../evals/school-gaps.json'
import { hash } from './v2-evidence'
import {
  checkBoardDocs,
  checkSimbli,
  simbliRoutes,
} from './v2-school-gaps-portals'

const record = (id: string) => records.find((r) => r.id === id)!

test('the frozen evidence covers every roster school without credit for an attachment alone', () => {
  const roster: {
    parish: string
    body: string
    schoolSystem: string
    kind: string
  }[] = JSON.parse(readFileSync('evals/school-systems.json', 'utf8'))
  const schools = roster.filter((b) => b.kind === 'school')
  expect(schools).toHaveLength(17)
  for (const school of schools) {
    const examples = records.filter(
      (r) => r.schoolSystem === school.schoolSystem,
    )
    expect(
      examples.every(
        (r) => r.parish === school.parish && r.body === school.body,
      ),
    ).toBe(true)
    expect(
      examples.some(
        (r) =>
          r.date >= '2026-11-18' &&
          r.date <= '2026-12-17' &&
          r.channel !== 'attachment',
      ),
      school.body,
    ).toBe(true)
  }
  expect(records.filter((r) => r.postedAt !== null).map((r) => r.id)).toEqual([
    'ascension-idfac-consent',
  ])
  expect(hash(JSON.stringify(records))).toBe(
    '32b392af4697277388f76636e9005a75b5fc1b0938f736175447c4cca1ed8c7a',
  )
})

const key = 'ContentPlaceHolder1_MeetingGrid_newGrid.'
const gridUrl =
  'https://simbli.eboardsolutions.com/SB_Meetings/SB_MeetingListing.aspx?S=36031128'
const vote = record('livingston-albany-vote')
const listing = 'livingston-school-board'
function grid(overrides: Record<string, unknown> = {}) {
  const url = new URL(vote.url)
  const row = {
    MM_DistrictID: 36031128,
    MM_Status: '1',
    ACCESS: 'P',
    ML_IsPublic: true,
    MM_AccessLevel: 0,
    MM_isTemplate: false,
    MM_DateTime: vote.date + 'T17:00:00',
    MM_MeetingTitle: 'Special Board Meeting',
    Master_MeetingID: vote.meetingId,
    MM_PublishedDate: vote.gridPublished,
    EncrSiteId: url.searchParams.get('endid'),
    EncrMeetingId: url.searchParams.get('enmid'),
    EncrTimeZone: 'Zone1234==',
    MinutesStatus: 'PUBLISHED',
    CanPrintMinutes: 1,
    ...overrides,
  }
  return (
    'ViewMeeting("36031128","6505","1","0","P",event);' +
    key +
    'dataBuffer=' +
    JSON.stringify([row]) +
    ';' +
    key
  )
}

test('public routes retain token padding, ignore directors and withhold unpublished minutes', () => {
  expect(simbliRoutes(listing, grid()).map((r) => r.url)).toEqual([
    record('livingston-albany-request').url,
    vote.url,
  ])
  for (const flag of [{ MinutesStatus: 'UNPUBLISHED' }, { CanPrintMinutes: 0 }])
    expect(simbliRoutes(listing, grid(flag)).map((r) => r.stage)).toEqual([
      'agenda',
    ])
  for (const changed of [
    { MM_DistrictID: 180001 },
    { ML_IsPublic: false },
    { MM_AccessLevel: 1 },
    { MM_isTemplate: true },
    { MM_MeetingTitle: 'EFID Board of Directors' },
    { EncrMeetingId: 'unsafe&extra=' },
    { Master_MeetingID: 6506 },
  ])
    expect(simbliRoutes(listing, grid(changed))).toEqual([])
})

test('a result must be in the named published item or its own voting comment', () => {
  function data(encryptedId: string) {
    const item = {
      Title: '5. Albany classroom renovation',
      Minutes: '<p>' + vote.quote + '</p>',
      IsEdit: false,
      Visibility: 0,
      IsReady: true,
      EncrId: 'item',
      MeetingOnlineVotings: [
        {
          IsDeleted: false,
          VotingComment: { EncrID: encryptedId, Comment: vote.result },
        },
      ],
    }
    return {
      LstItemMinutes: [
        null,
        null,
        null,
        null,
        item,
        { ...item, Minutes: vote.result },
      ],
    }
  }
  expect(() => checkSimbli(vote, gridUrl, grid(), data('item'))).not.toThrow()
  expect(() => checkSimbli(vote, gridUrl, grid(), data('other'))).toThrow()
  expect(() =>
    checkSimbli(
      vote,
      gridUrl,
      grid({ MinutesStatus: 'UNPUBLISHED' }),
      data('item'),
    ),
  ).toThrow()
  expect(() =>
    checkSimbli(
      vote,
      gridUrl,
      grid({ MM_DateTime: '2026-11-20' }),
      data('item'),
    ),
  ).toThrow()
})

test('an unrelated, deleted or unready agenda item cannot supply a vote or passage', () => {
  const agenda = record('livingston-albany-request')
  const row = {
    Title: '5. ' + agenda.quote,
    Visibility: 0,
    IsReady: true,
    Deleted: false,
    Level: 0,
  }
  const check = (changes: Record<string, unknown>) =>
    checkSimbli(agenda, gridUrl, grid(), [
      null,
      null,
      null,
      null,
      { ...row, ...changes },
      row,
    ])
  expect(() => check({})).not.toThrow()
  for (const changes of [
    { Visibility: 1 },
    { Deleted: true },
    { IsReady: false },
    { Title: '5. Other item' },
  ])
    expect(() => check(changes)).toThrow()
})

test('BoardDocs binds the roll call to the district, meeting, selected item and exact substitute', () => {
  const r = record('rapides-pilot-reserve')
  const id = new URL(r.url).searchParams.get('id')
  const html =
    '<div id="tab-meetings" aria-hidden="true">' +
    '<a class="meeting active" datenumber="20261201" href="' +
    r.url +
    '#"></a>' +
    '<div id="view-meeting"><div class="meeting-description">Regular meeting</div></div></div>' +
    '<li class="item public active" unique="' +
    id +
    '"></li>' +
    '<div id="view-agenda-item" security="public"><input name="agenda-item-unique" value="' +
    id +
    '">' +
    '<div id="ai-name">*9. Proposed allocation</div>' +
    '<div class="motion finalresolution"><div>Other motion</div></div>'.repeat(
      3,
    ) +
    '<div class="motion finalresolution"><div>' +
    r.quote +
    '</div><div>Final Resolution: Motion Carries</div>' +
    '<div>Aye: A, B, C, D, E, F</div><div>Nay: G, H, I</div></div></div>'
  expect(() => checkBoardDocs(r, html)).not.toThrow()
  for (const changed of [
    html.replace('20261201', '20261202'),
    html.replace('security="public"', 'security="private"'),
    html.replace('Motion Carries', 'Motion Fails'),
    html.replace('G, H, I', 'A, H, I'),
    html.replace('G, H, I', 'G, H'),
    html.replace('item public', 'item restricted'),
    html.replace('value="' + id + '"', 'value="DZZP9S638576"'),
    '<p>Loading agenda</p>',
  ])
    expect(() => checkBoardDocs(r, changed)).toThrow()
  expect(() => checkBoardDocs({ ...r, schoolSystem: '003' }, html)).toThrow()
  expect(() =>
    checkBoardDocs({ ...r, locator: 'Item 9, motion 1' }, html),
  ).toThrow()
})
