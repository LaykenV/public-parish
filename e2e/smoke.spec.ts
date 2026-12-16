import { readFile } from 'node:fs/promises'

import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

// Runs against the built site and the dev Convex deployment in .env.local.

const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
]

function watchErrors(page: Page) {
  const errors: Array<string> = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(String(error)))
  return errors
}

async function firstReceiptPath(page: Page): Promise<string> {
  await page.goto('/')
  const link = page.locator('main a[href^="/receipt/"]').first()
  await expect(link).toBeVisible({ timeout: 20_000 })
  const href = await link.getAttribute('href')
  if (!href) throw new Error('The home feed has no receipt link.')
  return href
}

async function expectCleanPage(page: Page, errors: Array<string>) {
  await expect(page.locator('h1')).toHaveCount(1)
  await expect(page.locator('h1')).toBeVisible()
  // Let live data settle before measuring.
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0, {
    timeout: 20_000,
  })
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  )
  expect(overflow).toBeLessThanOrEqual(0)
  expect(errors).toEqual([])
}

for (const viewport of VIEWPORTS) {
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport })

    for (const path of [
      '/',
      '/tracker/louisiana-utility-bill-hikes',
      '/ask',
      '/following',
      '/studio',
    ]) {
      test(`${path} renders cleanly`, async ({ page }) => {
        const errors = watchErrors(page)
        await page.goto(path)
        await expectCleanPage(page, errors)
      })
    }

    test('a real receipt renders cleanly', async ({ page }) => {
      const path = await firstReceiptPath(page)
      const errors = watchErrors(page)
      await page.goto(path)
      await expect(page.getByText('The money')).toBeVisible()
      await expectCleanPage(page, errors)
    })
  })
}

test('Share card downloads a PNG when the share sheet is missing', async ({
  page,
}) => {
  await page.addInitScript(() => {
    // Force the download path, even where Web Share exists.
    const proto = Navigator.prototype as unknown as Record<string, unknown>
    delete proto.share
    delete proto.canShare
  })
  const path = await firstReceiptPath(page)
  await page.goto(path)
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Share card' }).click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/^public-parish-.+\.png$/)
  const bytes = await readFile(await file.path())
  expect(bytes.subarray(1, 4).toString()).toBe('PNG')
  expect(bytes.length).toBeGreaterThan(20_000)
  await expect(page.getByRole('status').getByText('Saved')).toBeVisible()
})

test('/explore lands on the home page', async ({ page }) => {
  await page.goto('/explore')
  await expect(page).toHaveURL(/\/$/)
  await expect(page.locator('h1')).toHaveText(
    'Understand what Louisiana’s government is deciding.',
  )
})

test('/operations/sources lands on the studio sign-in gate', async ({
  page,
}) => {
  const ownerCalls: Array<string> = []
  page.on('websocket', (socket) => {
    socket.on('framesent', (frame) => {
      const text = String(frame.payload)
      for (const name of ['videoRadar', 'sources/owner', 'ai/spendingLedger']) {
        if (text.includes(name)) ownerCalls.push(name)
      }
    })
  })
  await page.goto('/operations/sources')
  await expect(page).toHaveURL(/\/studio$/)
  await expect(
    page.getByRole('button', { name: 'Sign in with Google' }),
  ).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('Video radar')).toHaveCount(0)
  expect(ownerCalls).toEqual([])
})

test('an unknown path shows Page not found', async ({ page }) => {
  await page.goto('/no-such-page')
  await expect(page.locator('h1')).toHaveText('Page not found')
})

const TRIGGER_ALL = /^All Louisiana\s*·\s*\d+\+?$/

// Lets every Convex message through except actions, and returns the ones it
// held back. Ask is an action that pays for a model call, so the tests that
// reach it stop the call here and read what would have been sent.
async function holdActions(page: Page): Promise<Array<string>> {
  const actions: Array<string> = []
  await page.routeWebSocket(/convex\.cloud/, (socket) => {
    const server = socket.connectToServer()
    socket.onMessage((message) => {
      const text = String(message)
      if (text.includes('"type":"Action"')) actions.push(text)
      else server.send(message)
    })
  })
  return actions
}

test('the hero card holds the place picker, the shortcuts and the Ask bar', async ({
  page,
}) => {
  await page.goto('/')
  const hero = page.getByRole('region', { name: 'Introduction' })
  await expect(hero.getByRole('button', { name: TRIGGER_ALL })).toBeVisible({
    timeout: 20_000,
  })
  await expect(
    hero.getByRole('group', { name: 'Jump to a place' }).getByRole('button'),
  ).toHaveText(['Statewide', 'Lafayette', 'Rapides', 'East Baton Rouge'])
  const ask = hero.getByRole('search')
  await expect(ask.getByPlaceholder('Ask public records…')).toBeVisible()
  await expect(ask.getByRole('button', { name: 'Ask' })).toBeVisible()
  await expect(
    hero.getByText('Answers come only from official records on file.'),
  ).toBeVisible()
  // The violet glow sits behind the card again.
  await expect(hero.locator('.hero-glow')).toHaveCount(1)
  expect(
    await hero
      .locator('.hero-glow')
      .evaluate((glow) => getComputedStyle(glow).backgroundImage),
  ).toContain('radial-gradient')

  // The card is the only place chooser. Receipts keeps the topic filter.
  await expect(
    page.getByRole('heading', { name: 'Across Louisiana' }),
  ).toBeVisible()
  await expect(
    page.getByRole('group', { name: 'Filter by place' }),
  ).toHaveCount(0)
  const receipts = page.locator('#receipts')
  await expect(
    receipts.getByRole('heading', { name: 'Receipts' }),
  ).toBeVisible()
  await expect(
    receipts
      .getByRole('group', { name: 'Filter by topic' })
      .getByRole('button'),
  ).not.toHaveCount(0)
})

test('the header is white on the dark band at home and dark on white elsewhere', async ({
  page,
}) => {
  const header = page.getByRole('banner')
  const brand = header.getByRole('link', { name: 'Public Parish' })
  const themeColor = page.locator('meta[name="theme-color"]')

  await page.goto('/')
  await expect(header).toHaveAttribute('data-header', 'dark')
  await expect(brand).toHaveCSS('color', 'rgb(255, 255, 255)')
  await expect(header.getByRole('link', { name: 'Ask' })).toHaveCSS(
    'color',
    'rgb(255, 255, 255)',
  )
  await expect(themeColor).toHaveAttribute('content', '#1b1230')

  await header.getByRole('link', { name: 'Ask' }).click()
  await expect(page).toHaveURL(/\/ask$/)
  await expect(header).toHaveAttribute('data-header', 'light')
  await expect(brand).toHaveCSS('color', 'rgb(31, 27, 46)')
  await expect(themeColor).toHaveAttribute('content', '#FFFFFF')
})

test('the picker searches all 64 parishes and opens a tracked one', async ({
  page,
}) => {
  await page.goto('/')
  const hero = page.getByRole('region', { name: 'Introduction' })
  await hero.getByRole('button', { name: TRIGGER_ALL }).click()
  const picker = page.getByRole('dialog', { name: 'Choose your parish' })
  const search = picker.getByPlaceholder('Search all 64 Louisiana parishes…')
  await expect(search).toBeFocused()
  // All Louisiana, Statewide, and the 64 parishes.
  await expect(picker.getByRole('option')).toHaveCount(66)
  await expect(
    picker.getByRole('option', { name: /^All Louisiana/, selected: true }),
  ).toBeVisible()
  await expect(picker.getByText('Coming soon')).toBeVisible()

  // A parish with no receipts yet offers alerts, not a feed.
  await search.fill('st tammany')
  await expect(picker.getByRole('option')).toHaveText([
    /^St\. Tammany\s*Get alerts$/,
  ])

  await search.fill('rap')
  await expect(picker.getByRole('option')).toHaveText([/^Rapides\s*\d+/])
  await search.press('Enter')
  await expect(picker).toHaveCount(0)
  await expect(page).toHaveURL(/place=rapides-parish/)
  await expect(
    hero.getByRole('button', { name: /^Rapides\s*·\s*\d+\+?$/ }),
  ).toBeFocused()
  await expect(
    hero.getByRole('button', { name: 'Rapides', exact: true, pressed: true }),
  ).toBeVisible()

  // The trackers step aside, so the parish sits right under the card.
  await expect(
    page.getByRole('heading', { name: 'Across Louisiana' }),
  ).toHaveCount(0)
  const receipts = page.locator('#receipts')
  await expect(receipts.getByText('Showing Rapides Parish')).toBeVisible()

  const topics = receipts.getByRole('group', { name: 'Filter by topic' })
  await topics.getByRole('button').first().click()
  await expect(page).toHaveURL(/topic=/)
  await expect(topics.getByRole('button', { pressed: true })).toHaveCount(1)

  await receipts.getByRole('button', { name: 'Show all Louisiana' }).click()
  await expect(page).not.toHaveURL(/place=/)
  await expect(
    page.getByRole('heading', { name: 'Across Louisiana' }),
  ).toBeVisible()
  await expect(hero.getByRole('button', { name: TRIGGER_ALL })).toBeVisible()
})

test('Escape closes the picker and a press outside does too', async ({
  page,
}) => {
  await page.goto('/')
  const hero = page.getByRole('region', { name: 'Introduction' })
  const trigger = hero.getByRole('button', { name: TRIGGER_ALL })
  const picker = page.getByRole('dialog', { name: 'Choose your parish' })
  await trigger.click()
  await expect(picker).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(picker).toHaveCount(0)
  await expect(trigger).toBeFocused()

  await trigger.click()
  await expect(picker).toBeVisible()
  await page.locator('h1').click()
  await expect(picker).toHaveCount(0)
  await expect(page).not.toHaveURL(/place=/)
})

test('a shortcut filters the page, keeps the card still, and turns off on a second press', async ({
  page,
}) => {
  await page.goto('/')
  // Measure once the page has settled, so only the press can move the card.
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0, {
    timeout: 20_000,
  })
  const hero = page.getByRole('region', { name: 'Introduction' })
  const shortcuts = hero.getByRole('group', { name: 'Jump to a place' })
  const before = await shortcuts.boundingBox()
  await shortcuts.getByRole('button', { name: 'Rapides' }).click()
  await expect(page).toHaveURL(/place=rapides-parish/)
  await expect(
    page.getByRole('heading', { name: 'Across Louisiana' }),
  ).toHaveCount(0)
  await expect(page.getByText('Showing Rapides Parish')).toBeVisible()
  const after = await shortcuts.boundingBox()
  expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0))).toBeLessThanOrEqual(2)

  await shortcuts
    .getByRole('button', { name: 'Rapides', pressed: true })
    .click()
  await expect(page).not.toHaveURL(/place=/)
  await expect(
    page.getByRole('heading', { name: 'Across Louisiana' }),
  ).toBeVisible()
  await expect(shortcuts.getByRole('button', { pressed: true })).toHaveCount(0)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('one button opens the picker as a sheet, and a parish\u2019s receipts show without scrolling', async ({
    page,
  }) => {
    await page.goto('/')
    const hero = page.getByRole('region', { name: 'Introduction' })
    // No row of shortcuts to scroll. The button is the whole chooser.
    await expect(
      hero.getByRole('group', { name: 'Jump to a place' }),
    ).toBeHidden()
    await hero.getByRole('button', { name: 'Choose your parish' }).tap()
    const picker = page.getByRole('dialog', { name: 'Choose your parish' })
    await expect(picker).toBeVisible()
    // The sheet runs edge to edge and sits on the bottom of the screen.
    await expect
      .poll(async () => {
        const box = await picker.boundingBox()
        return box ? [box.x, box.width, box.y + box.height] : null
      })
      .toEqual([0, 390, 844])
    await picker.getByRole('option', { name: /^Lafayette/ }).tap()
    await expect(picker).toHaveCount(0)
    await expect(page).toHaveURL(/place=lafayette-parish/)
    await expect(
      hero.getByRole('button', { name: /^Lafayette\s*·\s*\d+\+? receipts?$/ }),
    ).toBeVisible()
    await expect(page.getByText('Showing Lafayette Parish')).toBeInViewport()
    await expect(
      page.locator('#receipts').getByRole('heading', { name: 'Receipts' }),
    ).toBeInViewport()
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
  })
})

test('the hero Ask bar opens /ask with the question and asks it once', async ({
  page,
}) => {
  const actions = await holdActions(page)
  await page.goto('/?place=rapides-parish')
  const ask = page
    .getByRole('region', { name: 'Introduction' })
    .getByRole('search')
  const question = 'What did Rapides Parish budget for 2027?'

  // An empty question stays put.
  await ask.getByRole('button', { name: 'Ask' }).click()
  await expect(page).toHaveURL(/\/\?place=rapides-parish$/)
  await expect(ask.getByRole('searchbox')).toBeFocused()

  await ask.getByRole('searchbox').fill(`  ${question}  `)
  await ask.getByRole('searchbox').press('Enter')
  await expect(page).toHaveURL(/\/ask\?q=.+&place=rapides-parish$/)
  expect(new URL(page.url()).searchParams.get('q')).toBe(question)
  await expect(page.locator('h1')).toHaveText('Ask Louisiana public records')
  await expect(page.getByLabel('Your question')).toHaveValue(question)
  await expect(
    page.getByText('Answering from Rapides Parish receipts'),
  ).toBeVisible()
  // The question is already out. No second press on Ask.
  await expect(page.getByText('Checking official records…')).toBeVisible()
  await expect.poll(() => actions.length).toBe(1)
  const sent = JSON.parse(actions[0]) as {
    udfPath: string
    args: Array<Record<string, unknown>>
  }
  expect(sent.udfPath).toBe('ask:ask')
  expect(sent.args[0]).toMatchObject({
    question,
    jurisdictionSlug: 'rapides-parish',
  })
  await page.waitForTimeout(500)
  expect(actions).toHaveLength(1)
})

test('/ask?q= fills the box, and a question too short to ask waits', async ({
  page,
}) => {
  const actions = await holdActions(page)
  await page.goto('/ask?q=hi')
  await expect(page.getByLabel('Your question')).toHaveValue('hi')
  await expect(
    page.getByRole('button', { name: 'Ask', exact: true }),
  ).toBeDisabled()
  await expect(page.getByText(/Answering from/)).toHaveCount(0)
  await page.waitForTimeout(500)
  await expect(page.getByText('Checking official records…')).toHaveCount(0)
  expect(actions).toEqual([])

  // A question the router reads as a number still fills the box as text.
  await page.goto('/ask?q=2026&place=louisiana')
  await expect(page.getByLabel('Your question')).toHaveValue('2026')
  await expect(
    page.getByText('Answering from statewide receipts'),
  ).toBeVisible()
  await expect.poll(() => actions.length).toBe(1)

  // Dropping the place drops the linked question, so nothing is asked twice.
  await page.getByRole('button', { name: 'Ask all of Louisiana' }).click()
  await expect(page).toHaveURL(/\/ask$/)
  await page.waitForTimeout(500)
  expect(actions).toHaveLength(1)
})

const VIOLET = 'rgb(91, 58, 158)'
const WHITE = 'rgb(255, 255, 255)'

test('a Major receipt stands out by its surface and tag, with no side stripe', async ({
  page,
}) => {
  await page.goto('/')
  // The feed runs hottest first, so a Major receipt leads it.
  const major = page.locator('#receipts article[data-major="true"]').first()
  await expect(major).toBeVisible({ timeout: 20_000 })
  await expect(major).toHaveCSS('background-color', 'rgb(250, 248, 255)')
  await expect(major).toHaveCSS('border-left-width', '1px')
  await expect(major).toHaveCSS('border-color', 'rgb(221, 210, 242)')
  expect(
    await major.evaluate((card) => getComputedStyle(card).boxShadow),
  ).not.toContain('inset')
  const tag = major.locator('.chip').first()
  await expect(tag).toHaveText('Major')
  await expect(tag).toHaveCSS('background-color', VIOLET)
  await expect(tag).toHaveCSS('color', WHITE)

  // Every other receipt stays white with a grey border and no Major tag.
  const regular = page.locator('#receipts article:not([data-major])').first()
  for (const place of [
    'rapides-parish',
    'lafayette-parish',
    'east-baton-rouge-parish',
    'louisiana',
  ]) {
    await page.goto(`/?place=${place}`)
    await expect(
      page.locator('#receipts a[href^="/receipt/"]').first(),
    ).toBeVisible({ timeout: 20_000 })
    if ((await regular.count()) > 0) break
  }
  await expect(regular).toBeVisible()
  await expect(regular).toHaveCSS('background-color', WHITE)
  await expect(regular).toHaveCSS('border-color', 'rgb(229, 231, 235)')
  await expect(regular.getByText('Major', { exact: true })).toHaveCount(0)
})

test('Back returns to the filtered home page a reader came from', async ({
  page,
}) => {
  await page.goto('/?place=louisiana')
  const link = page.locator('main a[href^="/receipt/"]').first()
  await expect(link).toBeVisible({ timeout: 20_000 })
  await link.click()
  await expect(page).toHaveURL(/\/receipt\//)
  await page.getByRole('link', { name: 'Back' }).click()
  await expect(page).toHaveURL(/\/\?place=louisiana$/)
})

test('Back goes home from a deep link to a receipt or a tracker', async ({
  page,
}) => {
  const path = await firstReceiptPath(page)
  for (const deepLink of [path, '/tracker/louisiana-utility-bill-hikes']) {
    // A new tab, as a link from a video bio opens.
    const tab = await page.context().newPage()
    await tab.goto(deepLink)
    const back = tab.getByRole('link', { name: 'Back' })
    await expect(back).toHaveAttribute('href', '/')
    await back.click()
    await expect(tab).toHaveURL(/\/$/)
    await expect(tab.locator('h1')).toContainText('Understand what Louisiana')
    await tab.close()
  }
})

test('the home feed shows every receipt with no routine toggle', async ({
  page,
}) => {
  await page.goto('/')
  const receipts = page.locator('#receipts')
  await expect(receipts.locator('a[href^="/receipt/"]').first()).toBeVisible({
    timeout: 20_000,
  })
  await expect(page.getByText('Show routine filings')).toHaveCount(0)
  await expect(page.getByRole('checkbox')).toHaveCount(0)
})

test('a receipt page offers Ask about this record', async ({ page }) => {
  const path = await firstReceiptPath(page)
  await page.goto(path)
  const ask = page.getByTestId('inline-ask')
  await expect(
    ask.getByRole('heading', { name: 'Ask about this record' }),
  ).toBeVisible()
  await expect(
    ask.getByRole('button', { name: 'What else is in this record?' }),
  ).toBeVisible()
  await expect(
    ask.getByRole('button', { name: 'Who pays for this?' }),
  ).toHaveCount(0)
  await expect(ask.getByRole('button', { name: 'Ask' })).toBeDisabled()
})

test('a receipt starter shows a spinner while Ask checks the record', async ({
  page,
}) => {
  const actions = await holdActions(page)
  const path = await firstReceiptPath(page)
  await page.goto(path)
  const ask = page.getByTestId('inline-ask')
  const starter = ask.getByRole('button', {
    name: 'What else is in this record?',
  })
  await starter.click()
  await expect.poll(() => actions.length).toBe(1)
  expect(actions[0]).toContain('ask:askAboutReceipt')
  const button = ask.getByRole('button', { name: 'Asking' })
  await expect(button).toBeDisabled()
  await expect(button).toHaveAttribute('aria-busy', 'true')
  await expect(button.locator('.spinner')).toBeVisible()
  // The button stays violet, not the grey of a plain disabled button.
  await expect(button).toHaveCSS('background-color', 'rgb(91, 58, 158)')
  const pending = ask.getByTestId('ask-pending')
  await expect(pending.getByText('Checking the official record…')).toBeVisible()
  await expect(pending.locator('.spinner')).toBeVisible()
  await expect(starter).toBeDisabled()
})

test('/ask shows its starters and a spinner while a question is out', async ({
  page,
}) => {
  const actions = await holdActions(page)
  await page.goto('/ask')
  await expect(
    page.getByText('Answers come only from official records on file.'),
  ).toBeVisible()
  const ask = page.getByRole('button', { name: 'Ask', exact: true })
  const box = await ask.boundingBox()
  await page
    .getByRole('button', { name: 'Who got the biggest tax breaks recently?' })
    .click()
  await expect.poll(() => actions.length).toBe(1)
  const busy = page.getByRole('button', { name: 'Asking' })
  await expect(busy.locator('.spinner')).toBeVisible()
  // The button keeps its size while it spins.
  const busyBox = await busy.boundingBox()
  expect(busyBox?.width).toBeCloseTo(box?.width ?? 0, 0)
  expect(busyBox?.height).toBeCloseTo(box?.height ?? 0, 0)
  await expect(page.getByText('Checking official records…')).toBeVisible()
  await expect(
    page.getByTestId('ask-pending').locator('.spinner'),
  ).toBeVisible()
})

test('the proof quotes the record with no badge and no table pipes', async ({
  page,
}) => {
  const path = await firstReceiptPath(page)
  await page.goto(path)
  const proof = page.getByRole('region', { name: 'The proof' })
  await expect(
    proof.getByText('Quoted directly from the official record.'),
  ).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('Verified', { exact: true })).toHaveCount(0)
  for (const quote of await proof.locator('blockquote').allTextContents()) {
    expect(quote).not.toMatch(/^“\s*\|/)
  }
})

test('a tracker page offers Ask about this story', async ({ page }) => {
  await page.goto('/tracker/louisiana-utility-bill-hikes')
  const ask = page.getByTestId('inline-ask')
  await expect(
    ask.getByRole('heading', { name: 'Ask about this story' }),
  ).toBeVisible({ timeout: 20_000 })
  await ask.getByLabel('Your question').fill('What is the latest?')
  await expect(ask.getByRole('button', { name: 'Ask' })).toBeEnabled()
})

test('the home alert form picks Instant, Weekly, or Both, starting on Both', async ({
  page,
}) => {
  const actions = await holdActions(page)
  await page.goto('/')
  const form = page.locator('form').filter({
    has: page.getByTestId('alert-summary'),
  })
  await expect(form.getByTestId('alert-summary')).toHaveText(
    'For All Louisiana · Instant + weekly',
  )
  // The choices stay folded away until the reader asks for them.
  await expect(form.getByRole('group', { name: 'How often' })).toHaveCount(0)
  await form.getByRole('button', { name: 'Change' }).click()
  const often = form.getByRole('group', { name: 'How often' })
  await expect(often.getByRole('radio')).toHaveCount(3)
  await expect(often.getByRole('radio', { name: /^Both/ })).toBeChecked()
  await often.getByText('Weekly', { exact: true }).click()
  await expect(often.getByRole('radio', { name: /^Weekly/ })).toBeChecked()
  await expect(form.getByTestId('alert-summary')).toHaveText(
    'For All Louisiana · Weekly roundup',
  )
  await form.getByLabel('Email address').fill('resident@example.com')
  await form.getByRole('button', { name: 'Get alerts' }).click()
  await expect.poll(() => actions.length).toBe(1)
  const sent = JSON.parse(actions[0]) as {
    udfPath: string
    args: Array<Record<string, unknown>>
  }
  expect(sent.udfPath).toBe('email/subscriptions:requestEmailFollow')
  expect(sent.args[0]).toMatchObject({ cadence: 'weekly' })
})

test('the home alert card names its place and can change it', async ({
  page,
}) => {
  const actions = await holdActions(page)
  await page.goto('/')
  const card = page.locator('section').filter({
    has: page.getByRole('heading', { name: /Get an email when/ }),
  })
  await expect(card.getByTestId('alert-summary')).toContainText('All Louisiana')
  await card.getByRole('button', { name: 'Change' }).click()
  const places = card.getByRole('group', { name: 'Send alerts for' })
  await expect(places.getByRole('button')).toHaveText([
    'All Louisiana',
    'Statewide',
    'Lafayette Parish',
    'Rapides Parish',
    'East Baton Rouge Parish',
  ])
  await expect(
    card.getByRole('link', { name: 'Pick trackers' }),
  ).toHaveAttribute('href', '/following')
  await places.getByRole('button', { name: 'Lafayette Parish' }).click()
  await expect(card.getByRole('heading')).toHaveText(
    'Get an email when something big drops in Lafayette Parish.',
  )
  await expect(card.getByTestId('alert-summary')).toContainText(
    'Lafayette Parish',
  )
  await card.getByLabel('Email address').fill('resident@example.com')
  await card.getByRole('button', { name: 'Get alerts' }).click()
  await expect.poll(() => actions.length).toBe(1)
  const sent = JSON.parse(actions[0]) as {
    args: Array<Record<string, unknown>>
  }
  expect(sent.args[0]).toMatchObject({
    targetType: 'jurisdiction',
    targetKey: 'lafayette-parish',
  })
})

test('a parish with no receipts yet shows its alert signup in place of receipts', async ({
  page,
}) => {
  const errors = watchErrors(page)
  const actions = await holdActions(page)
  await page.goto('/')
  const hero = page.getByRole('region', { name: 'Introduction' })
  await hero.getByRole('button', { name: TRIGGER_ALL }).click()
  const picker = page.getByRole('dialog', { name: 'Choose your parish' })
  const search = picker.getByPlaceholder('Search all 64 Louisiana parishes…')
  await search.fill('st tammany')
  await search.press('Enter')
  await expect(picker).toHaveCount(0)
  await expect(page).toHaveURL(/place=st-tammany-parish/)

  const receipts = page.locator('#receipts')
  await expect(receipts.getByText('Showing St. Tammany Parish')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Receipts' })).toHaveCount(0)
  const card = page.locator('section').filter({
    has: page.getByRole('heading', {
      name: 'No records from St. Tammany Parish yet. Get an email when we add it.',
    }),
  })
  await expect(card.getByTestId('alert-summary')).toContainText(
    'St. Tammany Parish',
  )
  await card.getByLabel('Email address').fill('resident@example.com')
  await card.getByRole('button', { name: 'Get alerts' }).click()
  await expect.poll(() => actions.length).toBe(1)
  const sent = JSON.parse(actions[0]) as {
    args: Array<Record<string, unknown>>
  }
  expect(sent.args[0]).toMatchObject({
    targetType: 'jurisdiction',
    targetKey: 'st-tammany-parish',
  })

  // Its question goes to all of Louisiana, since it has no receipts.
  await hero.getByLabel('Ask a question').fill('What is new with roads?')
  await hero.getByRole('button', { name: 'Ask' }).click()
  await expect(page).toHaveURL(/\/ask\?q=/)
  await expect(page).not.toHaveURL(/place=/)
  expect(errors).toEqual([])
})

test('/following can add a parish with no receipts yet', async ({ page }) => {
  await page.goto('/following?place=st-tammany-parish')
  const places = page.getByRole('group', { name: 'Places' })
  await expect(
    places.getByRole('checkbox', { name: /^St\. Tammany Parish/ }),
  ).toBeChecked()
  await expect(places.getByText('No records yet.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Get alerts' })).toBeEnabled()

  const add = page.getByLabel('Don’t see your parish?')
  await add.selectOption('winn-parish')
  await expect(
    places.getByRole('checkbox', { name: /^Winn Parish/ }),
  ).toBeChecked()

  // One signup saves 13 picks at most, so a 14th turns the button off.
  for (const parish of [
    'acadia',
    'allen',
    'ascension',
    'assumption',
    'avoyelles',
    'beauregard',
    'bienville',
    'bossier',
    'caddo',
    'calcasieu',
    'caldwell',
  ]) {
    await add.selectOption(`${parish}-parish`)
  }
  await expect(places.getByRole('checkbox', { checked: true })).toHaveCount(13)
  await expect(page.getByRole('button', { name: 'Get alerts' })).toBeEnabled()
  await add.selectOption('cameron-parish')
  await expect(page.getByRole('button', { name: 'Get alerts' })).toBeDisabled()
  await expect(
    page.getByText('Pick up to 13 places and trackers at a time.'),
  ).toBeVisible()
})

test('/following offers all three cadences and starts on Both', async ({
  page,
}) => {
  await page.goto('/following')
  const often = page.getByRole('group', { name: 'How often' })
  await expect(often.getByRole('radio')).toHaveCount(3)
  await expect(
    often.getByRole('radio', { name: 'Both (instant + weekly roundup)' }),
  ).toBeChecked()
})

test('tracker artwork falls back from responsive width to full-size original to drawn cover', async ({
  page,
}) => {
  const trackerPath = '/tracker/louisiana-utility-bill-hikes'
  const img = page.locator('article img').first()

  // Missing responsive asset falls back to the full-size original webp.
  await page.route(/\/trackers\/w\d+\/.+\.webp$/, (route) =>
    route.fulfill({ status: 404 }),
  )
  await page.goto(trackerPath)
  await expect(img).toBeVisible({ timeout: 20_000 })
  await expect
    .poll(() =>
      img.evaluate((el: HTMLImageElement) =>
        el.complete && el.naturalWidth > 0
          ? new URL(el.currentSrc).pathname
          : null,
      ),
    )
    .toBe('/trackers/louisiana-utility-bill-hikes.webp')

  // When both responsive and full-size images fail, the drawn cover appears.
  await page.route(/\/trackers\/.+\.webp$/, (route) =>
    route.fulfill({ status: 404 }),
  )
  await page.goto(trackerPath)
  await expect(page.getByTestId('drawn-cover')).toBeVisible({ timeout: 20_000 })
})
