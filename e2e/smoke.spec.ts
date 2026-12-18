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
      await expect(
        page.getByRole('heading', { name: 'Evidence' }),
      ).toBeVisible()
      await expectCleanPage(page, errors)
      for (const selector of [
        '.receipt-title',
        '.receipt-stamp',
        '.receipt-prose',
        '#proof-title',
      ]) {
        await expect(page.locator(selector)).toHaveCSS(
          'text-align',
          /^(start|left)$/,
        )
      }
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
    'What’s happening in your parish?',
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

// Keep model and email actions local. Tests can leave a request pending
// or provide synthetic responses to exercise the next steps.
async function holdActions(
  page: Page,
  replies: Array<unknown> = [],
): Promise<Array<string>> {
  const actions: Array<string> = []
  await page.routeWebSocket(/convex\.cloud/, (socket) => {
    const server = socket.connectToServer()
    socket.onMessage((message) => {
      const text = String(message)
      if (!text.includes('"type":"Action"')) {
        server.send(message)
        return
      }
      actions.push(text)
      if (replies.length) {
        const { requestId } = JSON.parse(text) as { requestId: number }
        socket.send(
          JSON.stringify({
            type: 'ActionResponse',
            requestId,
            success: true,
            result: replies.shift(),
            logLines: [],
          }),
        )
      }
    })
  })
  return actions
}

test('dark skip link and keyboard map keep focus visible', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('pp-theme', 'dark'))
  await page.goto('/')
  const skip = page.getByRole('link', { name: 'Skip to content' })
  await expect(page.getByRole('banner')).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(skip).toBeFocused()
  await expect(skip).toHaveCSS('color', 'rgb(48, 32, 63)')
  await expect(skip).toHaveCSS('background-color', 'rgb(249, 242, 252)')
  const enlarge = page.getByRole('button', { name: 'Enlarge parish map' })
  await enlarge.press('Enter')
  await expect(page.getByRole('button', { name: 'Close map' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(enlarge).toBeFocused()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  const map = page.getByRole('listbox', { name: 'Louisiana parish map' })
  await expect(map).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(
    map.getByRole('option', { selected: true }),
  ).toHaveAccessibleName('Acadia Parish')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/place=acadia-parish/)
})

test('touch on a wide map still needs confirmation with a mouse attached', async ({
  page,
}) => {
  await page.goto('/')
  await page
    .locator('[data-parish="evangeline-parish"]')
    .evaluate((el) =>
      el.dispatchEvent(
        new PointerEvent('click', { pointerType: 'touch', bubbles: true }),
      ),
    )
  await expect(
    page.getByRole('button', { name: 'View Evangeline Parish' }),
  ).toBeVisible()
})

test('the map hovers and selects the same parish in both sizes', async ({
  page,
}) => {
  await page.goto('/')
  const map = page.locator('.atlas')
  await expect(map.locator('.hit')).toHaveCount(64)
  for (const expanded of [false, true]) {
    if (expanded) await page.getByLabel('Enlarge parish map').click()
    const parish = map.locator('[data-parish="evangeline-parish"]')
    await parish.hover()
    await expect(page.locator('.parish-hint')).toContainText(
      'Evangeline Parish',
    )
    await expect(map.locator('.raised')).toHaveAttribute(
      'd',
      (await parish.getAttribute('d'))!,
    )
  }
  await map.locator('[data-parish="evangeline-parish"]').click()
  await expect(page).toHaveURL(/place=evangeline-parish/)
})

test('search all 64 parishes, close with Escape or outside the sheet, and remember a pick', async ({
  page,
}) => {
  await page.goto('/')
  const button = page.getByRole('button', { name: 'Find your parish' })
  const picker = page.getByRole('dialog', { name: 'Find your parish' })
  await button.click()
  await expect(picker.locator('.sheet-list button')).toHaveCount(66)
  await expect(picker.getByText(/With receipts/)).toBeVisible()
  await expect(page.locator('.atlas .tile.covered').first()).toBeAttached()
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()
  await button.click()
  await page.mouse.click(5, 5)
  await expect(picker).toBeHidden()
  await button.click()
  await picker.getByRole('searchbox').fill('saint tammany')
  await picker.getByRole('button', { name: 'St. Tammany Parish' }).click()
  await expect(page).toHaveURL(/place=st-tammany-parish/)
  await page.goto('/')
  await expect(page).toHaveURL(/place=st-tammany-parish/)
  await page.getByRole('link', { name: 'Public Parish home' }).click()
  await expect(page).toHaveURL(/\/$/)
})

test('a parish with no receipts offers alerts for that parish', async ({
  page,
}) => {
  const actions = await holdActions(page)
  await page.goto('/?place=st-tammany-parish')
  await expect(
    page.getByRole('heading', {
      name: 'No receipts from St. Tammany Parish yet',
    }),
  ).toBeVisible()
  await page.getByLabel('Email address').fill('resident@example.com')
  await page.getByRole('button', { name: 'Send code' }).click()
  await expect.poll(() => actions.length).toBe(1)
  expect(actions[0]).toContain('st-tammany-parish')
})

test.describe('mobile navigation', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
  test('correct a map choice, switch from the header and open the menu from the top', async ({
    page,
  }) => {
    await page.goto('/')
    await page.getByLabel('Enlarge parish map').tap()
    await page.locator('[data-parish="evangeline-parish"]').tap()
    await expect(
      page.getByRole('button', { name: 'View Evangeline Parish' }),
    ).toBeVisible()
    await page.locator('[data-parish="rapides-parish"]').tap()
    await page.getByRole('button', { name: 'View Rapides Parish' }).tap()
    await page.getByRole('button', { name: 'Rapides, change parish' }).tap()
    await page.getByRole('button', { name: 'Lafayette Parish' }).tap()
    await expect(
      page.getByRole('button', { name: 'Lafayette, change parish' }),
    ).toBeVisible()
    await expect(page.locator('.receipt-row').first()).toBeInViewport()
    await page.locator('.receipt-row h3 a').first().tap()
    await expect(page).toHaveURL(/\/receipt\//)
    await expect(page.locator('.receipt-title')).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Lafayette, change parish' }),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Menu', exact: true }).tap()
    const menu = page.getByRole('dialog', { name: 'Menu' })
    expect((await menu.boundingBox())?.y).toBe(0)
    await menu.getByText('Trackers').tap()
    await expect(
      page.getByRole('dialog', { name: 'Trackers' }).getByRole('link').first(),
    ).toBeVisible()
  })
})

test('paper theme, topic filter, evidence, and saved receipts', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByLabel('Use dark paper').click()
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page
    .getByRole('button', { name: 'Filter by topic, All topics' })
    .click()
  await page
    .getByRole('dialog')
    .getByRole('checkbox', { name: 'Utility bills' })
    .check()
  await page.getByRole('button', { name: 'Show receipts' }).click()
  await expect(page).toHaveURL(/topic=utilities/)
  const first = page.locator('.receipt-row').first()
  await first.getByText('See evidence').click()
  await expect(first.locator('blockquote')).toBeVisible()
  await expect(first.locator('a[target=_blank]')).toHaveAttribute(
    'href',
    /^https?:/,
  )
  const headline = await first.locator('h3').innerText()
  await expect(first.getByLabel('Save receipt')).toHaveAccessibleDescription(
    headline,
  )
  await expect(first.getByText('Hide evidence')).toHaveAccessibleDescription(
    headline,
  )
  await first.getByLabel('Save receipt').click()
  await page.getByRole('link', { name: 'Saved' }).click()
  await page.reload()
  await expect(first.locator('h3')).toHaveText(headline)
  await first.getByLabel('Remove saved receipt').click()
  await expect(page.getByText(/Use the bookmark/)).toBeVisible()
})

test('Ask keeps a draft when closed and sends from the selected parish', async ({
  page,
}) => {
  const actions = await holdActions(page)
  await page.goto('/?place=rapides-parish')
  const ask = page.getByRole('banner').getByText('Ask')
  await ask.click()
  const input = page.getByLabel('Your question')
  await input.fill('What did the parish budget for roads?')
  await page.keyboard.press('Escape')
  await ask.click()
  await expect(input).toHaveValue('What did the parish budget for roads?')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Ask', exact: true })
    .click()
  await expect(page.getByTestId('ask-pending')).toBeVisible()
  await expect.poll(() => actions.length).toBe(1)
  expect(actions[0]).toContain('rapides-parish')
})

test('a receipt opens its quotes and asks about this record', async ({
  page,
}) => {
  const actions = await holdActions(page)
  const path = await firstReceiptPath(page)
  await page.goto(path)
  const proof = page.getByRole('region', { name: 'Evidence' })
  await expect(proof.locator('blockquote').first()).toBeVisible()
  for (const q of await proof.locator('blockquote').allTextContents())
    expect(q).not.toMatch(/^“\s*\|/)
  await page.getByText('Ask about this record').click()
  await page
    .getByRole('dialog')
    .getByText('What else is in this record?')
    .click()
  await expect(page.getByTestId('ask-pending')).toBeVisible()
  await expect.poll(() => actions.length).toBe(1)
  expect(actions[0]).toContain('ask:askAboutReceipt')
  expect(actions[0]).toContain(path.split('/').at(-1))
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
  await expect(page.locator('.ask-question')).toHaveText('2026')
  await expect(page.locator('.ask-scope')).toBeVisible()
  await expect.poll(() => actions.length).toBe(1)

  await expect(page).toHaveURL(/\/ask\?place=louisiana$/)
  // Dropping the place must not resend the linked question.
  await page.getByRole('button', { name: 'Ask all of Louisiana' }).click()
  await expect(page).toHaveURL(/\/ask$/)
  await page.waitForTimeout(500)
  expect(actions).toHaveLength(1)
})

test('Back and reload do not resubmit a linked Ask question', async ({
  page,
}) => {
  const actions = await holdActions(page)
  await page.goto('/ask?q=What+was+approved%3F')
  await expect.poll(() => actions.length).toBe(1)
  await expect(page).toHaveURL(/\/ask$/)
  await page.getByRole('button', { name: 'Close Ask' }).click()
  await expect(page).toHaveURL(/\/$/)
  await page.goBack()
  await expect(page.getByLabel('Your question')).toHaveValue('')
  await page.reload()
  await expect(page.getByLabel('Your question')).toHaveValue('')
  expect(actions).toHaveLength(1)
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
    await expect(tab.locator('h1')).toContainText('What’s happening')
    await tab.close()
  }
})

test('a tracker opens Ask with its own records in scope', async ({ page }) => {
  const actions = await holdActions(page)
  await page.goto('/tracker/louisiana-utility-bill-hikes')
  await page.getByRole('button', { name: 'Ask about this story' }).click()
  const ask = page.getByRole('dialog', { name: 'Ask Public Parish' })
  await ask.getByRole('button', { name: 'What is the latest?' }).click()
  await expect.poll(() => actions.length).toBe(1)
  const sent = JSON.parse(actions[0]) as {
    udfPath: string
    args: Array<Record<string, unknown>>
  }
  expect(sent.udfPath).toBe('ask:askAboutTracker')
  expect(sent.args[0]).toMatchObject({
    trackerSlug: 'louisiana-utility-bill-hikes',
  })
  await page.keyboard.press('Escape')
  await expect(ask).toBeHidden()
  await expect(page).toHaveURL(/tracker\/louisiana-utility-bill-hikes$/)
})

test('a shared alerts link sets the header and Ask scope', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem('pp-parish', 'rapides-parish'),
  )
  await page.goto('/following?place=lafayette-parish')
  const banner = page.getByRole('banner')
  await expect(
    banner.getByRole('button', { name: 'Lafayette, change parish' }),
  ).toBeVisible()
  await banner.getByText('Ask').click()
  await expect(page.locator('.ask-scope')).toContainText('Lafayette Parish')
})

test('/following can include parishes with no receipts and limits each signup to 13 picks', async ({
  page,
}) => {
  await page.goto('/following?place=st-tammany-parish')
  await expect(page.getByText(/No records yet/)).toBeVisible()
  await page.getByRole('button', { name: 'Edit places and trackers' }).click()
  const picker = page.getByRole('dialog', { name: 'Places and trackers' })
  const search = picker.getByRole('searchbox')
  await search.fill('statewide')
  await expect(
    picker.getByRole('checkbox', { name: 'State government' }),
  ).toBeVisible()
  await search.fill('louisiana')
  await expect(
    picker.getByRole('checkbox', { name: /^All receipts/ }),
  ).toBeVisible()
  await expect(
    picker.getByRole('checkbox', { name: 'State government' }),
  ).toBeVisible()
  await search.fill('saint tammany')
  await expect(
    picker.getByRole('checkbox', { name: /^St\. Tammany Parish/ }),
  ).toBeChecked()
  await search.fill('Winn')
  await picker.getByRole('checkbox', { name: /^Winn Parish/ }).check()
  await search.clear()
  const parishes = picker.getByRole('group', { name: 'Parishes' })
  await expect(parishes.getByRole('checkbox')).toHaveCount(64)
  for (let i = 0; i < 11; i++) {
    await parishes.getByRole('checkbox').nth(i).check()
  }
  await expect(parishes.getByRole('checkbox', { checked: true })).toHaveCount(
    13,
  )
  await expect(parishes.getByRole('checkbox').nth(11)).toBeDisabled()
  await parishes.getByRole('checkbox').first().uncheck()
  await expect(parishes.getByRole('checkbox').nth(11)).toBeEnabled()
  await picker.getByRole('button', { name: /^Done/ }).click()
  await expect(picker).toBeHidden()
  await expect(
    page.getByRole('button', { name: 'Remove Winn Parish' }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Send code' })).toBeEnabled()
})

test('/following keeps the tracker when switching to all Louisiana and offers three cadences', async ({
  page,
}) => {
  const actions = await holdActions(page)
  await page.goto(
    '/following?place=lafayette-parish&tracker=louisiana-utility-bill-hikes',
  )
  const often = page.getByRole('group', { name: 'How often' })
  await expect(often.getByRole('radio')).toHaveCount(3)
  await expect(often.getByRole('radio', { name: /^Both/ })).toBeChecked()
  await often.getByText('Weekly', { exact: true }).click()
  await page.getByRole('button', { name: 'Edit places and trackers' }).click()
  const picker = page.getByRole('dialog', { name: 'Places and trackers' })
  await picker.getByRole('checkbox', { name: /^All receipts/ }).check()
  await picker.getByRole('button', { name: /^Done/ }).click()
  await expect(picker).toBeHidden()
  await expect(
    page.getByRole('button', { name: 'Remove Lafayette Parish' }),
  ).toHaveCount(0)
  await expect(
    page.getByRole('button', { name: 'Remove All receipts' }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Remove Utility bills' }),
  ).toBeVisible()
  await page.getByLabel('Email address').fill('resident@example.com')
  await page.getByRole('button', { name: 'Send code' }).click()
  await expect.poll(() => actions.length).toBe(1)
  const sent = JSON.parse(actions[0]) as {
    udfPath: string
    args: Array<Record<string, unknown>>
  }
  expect(sent.udfPath).toBe('email/subscriptions:requestEmailFollow')
  expect(sent.args[0]).toMatchObject({
    targetType: 'tracker',
    targetKey: 'louisiana-utility-bill-hikes',
    cadence: 'weekly',
  })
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

test('desktop parish selection moves to header and pelican returns home', async ({
  page,
}) => {
  await page.goto('/?place=lafayette-parish')
  const header = page.getByRole('banner')
  await header.getByRole('button', { name: 'Lafayette, change parish' }).click()
  const picker = page.getByRole('dialog')
  await expect(
    picker.getByRole('button', { name: 'All receipts' }),
  ).toBeVisible()
  await picker.getByRole('button', { name: 'State government' }).click()
  await expect(
    header.getByRole('button', { name: 'State government, change parish' }),
  ).toBeVisible()
  await header.getByRole('link', { name: 'Public Parish home' }).click()
  await expect(
    page.getByRole('button', { name: 'Find your parish' }),
  ).toBeVisible()
  await page.reload()
  await expect(
    header.getByRole('button', { name: 'State government, change parish' }),
  ).toBeVisible()
  await header
    .getByRole('button', { name: 'State government, change parish' })
    .click()
  await picker.getByRole('button', { name: 'All receipts' }).click()
  await expect(page).toHaveURL(/\/$/)
  await page.reload()
  await expect(
    page.getByRole('button', { name: 'Find your parish' }),
  ).toBeVisible()
})
test('topic selections survive refresh and cancel, page together and clear', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByText('All topics').click()
  const dialog = page.getByRole('dialog')
  for (const name of ['Utility bills', 'Contracts and spending'])
    await dialog.getByRole('checkbox', { name }).check()
  await dialog.getByRole('button', { name: 'Show receipts' }).click()
  await expect(page.getByText('2 topics')).toBeVisible()
  await page.reload()
  await expect(page.locator('.receipt-row')).toHaveCount(6)
  const first = await page
    .locator('.receipt-row h3 a')
    .evaluateAll((links) => links.map((a) => a.getAttribute('href')))
  await page.getByText('Show more receipts').click()
  await expect(page.locator('.receipt-row')).toHaveCount(12)
  const all = await page
    .locator('.receipt-row h3 a')
    .evaluateAll((links) => links.map((a) => a.getAttribute('href')))
  expect(new Set(all).size).toBe(12)
  expect(all.slice(0, 6)).toEqual(first)
  const later = page.locator('.receipt-row h3 a').nth(10)
  await later.click()
  await page.getByRole('link', { name: 'Back' }).click()
  await expect(later).toBeInViewport()
  await page.evaluate(() => window.scrollTo(0, 0))
  await page
    .getByRole('banner')
    .getByRole('link', { name: 'Alerts', exact: true })
    .click()
  await expect(
    page.getByRole('button', { name: 'Choose places and trackers' }),
  ).toBeVisible()
  await page.goBack()
  await expect(page.locator('.receipt-row')).toHaveCount(6)
  await expect(page.locator('.parish-hero')).toBeInViewport()
  await page.getByText('2 topics').click()
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(2)
  await dialog.getByText('Clear all').click()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await page.getByText('2 topics').click()
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(2)
  await dialog.getByText('Clear all').click()
  await dialog.getByText('Show receipts').click()
  await expect(page.getByText('All topics')).toBeVisible()
})

test.describe('phone drawer controls', () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true })
  test('touch opens sheets and Ask without a close focus ring', async ({
    page,
  }) => {
    await page.goto('/')
    await page.getByRole('button', { name: 'Find your parish' }).tap()
    const dialog = page.getByRole('dialog')
    await expect(dialog.locator('h2')).toBeFocused()
    await expect(
      dialog.getByRole('button', { name: 'Close' }),
    ).not.toBeFocused()
    await dialog
      .getByRole('button', { name: 'St. John the Baptist Parish' })
      .tap()
    await expect(
      page.getByRole('button', { name: /St. John the Baptist, change parish/ }),
    ).toBeVisible()
    await page.getByRole('button', { name: 'Ask', exact: true }).tap()
    await expect(dialog.locator('.ask-head strong')).toBeFocused()
    await expect(
      dialog.getByRole('button', { name: 'Close Ask' }),
    ).not.toBeFocused()
    await dialog.getByRole('button', { name: 'Close Ask' }).tap()
    await page.getByRole('link', { name: 'Public Parish home' }).tap()
    await expect(
      page.getByRole('button', { name: 'Find your parish' }),
    ).toBeVisible()
  })
  test('a short screen can scroll to the last parish and reach Done', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 340, height: 428 })
    await page.goto('/following')
    await page.getByRole('button', { name: 'Choose places and trackers' }).tap()
    const picker = page.getByRole('dialog')
    const last = picker.getByRole('checkbox', { name: /Winn Parish/ })
    await last.scrollIntoViewIfNeeded()
    await expect(last).toBeInViewport()
    await last.check()
    await expect(picker.getByRole('button', { name: 'Done' })).toBeInViewport()
    await picker.getByRole('button', { name: 'Done' }).tap()
    await expect(picker).toBeHidden()
    await expect(
      page.getByRole('button', { name: 'Remove Winn Parish' }),
    ).toBeVisible()
  })
  test('Ask drawer covers the background and stays compact when a mobile keyboard opens', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const target = new EventTarget()
      const state = { height: 740, offsetTop: 0, scale: 1 }
      const fake = {
        get height() {
          return state.height
        },
        get offsetTop() {
          return state.offsetTop
        },
        get scale() {
          return state.scale
        },
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target),
      }
      Object.defineProperty(window, 'visualViewport', {
        configurable: true,
        get: () => fake,
      })
      ;(
        window as unknown as {
          __setVisualViewport: (next: Partial<typeof state>) => void
        }
      ).__setVisualViewport = (next) => {
        Object.assign(state, next)
        target.dispatchEvent(new Event('resize'))
        target.dispatchEvent(new Event('scroll'))
      }
    })
    const path = await firstReceiptPath(page)
    await page.goto(path)
    await page.getByRole('button', { name: 'Ask about this record' }).tap()
    const dialog = page.getByRole('dialog', { name: 'Ask Public Parish' })
    await expect(dialog).toHaveAttribute('data-settled', '')
    await expect(page.locator('main')).toHaveCSS('visibility', 'hidden')

    // Focus the composer, then simulate Safari shrinking visualViewport and panning offsetTop.
    await dialog.getByLabel('Your question').tap()
    await page.evaluate(() => {
      ;(
        window as unknown as {
          __setVisualViewport: (next: {
            height: number
            offsetTop: number
          }) => void
        }
      ).__setVisualViewport({ height: 420, offsetTop: 320 })
    })

    const chat = dialog.locator('.ask-chat')
    await expect(chat).toHaveAttribute('data-short', '')
    await expect(chat).toHaveAttribute('data-keyboard', '')
    const geometry = await dialog.evaluate((el) => {
      const chatEl = el.querySelector('.ask-chat')!
      const logEl = el.querySelector('.ask-log')!
      const headingEl = el.querySelector('.ask-welcome h1')!
      const inputEl = el.querySelector('textarea')!
      const dialogRect = el.getBoundingClientRect()
      const chatRect = chatEl.getBoundingClientRect()
      const logRect = logEl.getBoundingClientRect()
      const headingRect = headingEl.getBoundingClientRect()
      const inputRect = inputEl.getBoundingClientRect()
      return {
        askTop: el.style.getPropertyValue('--ask-top'),
        askHeight: el.style.getPropertyValue('--ask-height'),
        dialogTop: Math.round(dialogRect.top),
        dialogHeight: Math.round(dialogRect.height),
        chatTop: Math.round(chatRect.top),
        chatHeight: Math.round(chatRect.height),
        logScrollTop: logEl.scrollTop,
        headingInsideLog:
          headingRect.top >= logRect.top &&
          headingRect.bottom <= logRect.bottom,
        inputInsideChat:
          inputRect.top >= chatRect.top && inputRect.bottom <= chatRect.bottom,
      }
    })
    expect(geometry.askTop).toBe('320px')
    expect(geometry.askHeight).toBe('420px')
    expect(geometry.dialogTop).toBe(0)
    expect(geometry.dialogHeight).toBeGreaterThanOrEqual(740 + 320)
    expect(geometry.chatTop).toBe(320)
    expect(geometry.chatHeight).toBe(420)
    expect(geometry.logScrollTop).toBe(0)
    expect(geometry.headingInsideLog).toBe(true)
    expect(geometry.inputInsideChat).toBe(true)

    // Dismissing the keyboard (Done) resets top immediately even while Safari's
    // visualViewport still reports stale offsetTop/height for a few hundred ms.
    await dialog.getByLabel('Your question').blur()
    await page.evaluate(() => {
      ;(
        window as unknown as {
          __setVisualViewport: (next: {
            height: number
            offsetTop: number
          }) => void
        }
      ).__setVisualViewport({ height: 420, offsetTop: 320 })
    })
    await expect(chat).not.toHaveAttribute('data-keyboard')
    const afterBlur = await dialog.evaluate((el) => ({
      askTop: el.style.getPropertyValue('--ask-top'),
      chatTop: Math.round(
        el.querySelector('.ask-chat')!.getBoundingClientRect().top,
      ),
    }))
    expect(afterBlur.askTop).toBe('0px')
    expect(afterBlur.chatTop).toBe(0)

    // Final visualViewport settle restores normal tracking cleanly.
    await page.evaluate(() => {
      ;(
        window as unknown as {
          __setVisualViewport: (next: {
            height: number
            offsetTop: number
          }) => void
        }
      ).__setVisualViewport({ height: 740, offsetTop: 0 })
    })
    await expect
      .poll(() =>
        dialog.evaluate((el) =>
          Math.round(
            el.querySelector('.ask-chat')!.getBoundingClientRect().height,
          ),
        ),
      )
      .toBe(740)

    await dialog.getByRole('button', { name: 'Close Ask' }).tap()
    await expect(dialog).toBeHidden()
    await expect(page.locator('main')).toHaveCSS('visibility', 'visible')
  })
})

test('Ask can follow a cited receipt and retry without changing its source', async ({
  page,
}) => {
  const citation = {
    slug: 'example-budget',
    headline: 'Example budget',
    quote: 'A budget hearing. '.repeat(150),
    pdfUrl: 'https://example.org/record.pdf',
  }
  const actions = await holdActions(page, [
    {
      answer: 'See the hearing notice.',
      outcome: 'answered',
      citations: [citation],
    },
    { answer: 'Please try again.', outcome: 'failed', citations: [] },
    {
      answer: 'The notice lists a hearing.',
      outcome: 'answered',
      citations: [citation],
    },
  ])
  await page.goto('/')
  await page.getByRole('banner').getByText('Ask').click()
  await page.locator('.ask-starters button').first().click()
  await page.locator('.ask-proof summary').click()
  const jump = page.getByRole('button', { name: 'Jump to latest' })
  await expect(jump).toBeVisible()
  await page.locator('.ask-proof summary').click()
  await expect(jump).toBeHidden()
  await page.locator('.ask-proof summary').click()
  await jump.click()
  await expect(
    page.getByRole('link', { name: 'Official record' }),
  ).toHaveAttribute('href', citation.pdfUrl)
  await page.getByRole('button', { name: 'Ask about this receipt' }).click()
  const question = page.getByLabel('Your question')
  await question.fill('What does the notice list?')
  await question.press('Enter')
  await page.getByLabel('Remove follow-up receipt').click()
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByText('The notice lists a hearing.')).toBeVisible()
  await expect(page.locator('.ask-turn')).toHaveCount(2)
  expect(actions).toHaveLength(3)
  for (const request of actions.slice(1))
    expect(JSON.parse(request)).toMatchObject({
      udfPath: 'ask:askAboutReceipt',
      args: [
        { receiptSlug: citation.slug, question: 'What does the notice list?' },
      ],
    })
  await page.getByRole('button', { name: 'New chat' }).click()
  await expect(page.locator('.ask-turn')).toHaveCount(0)
})

test('alert verification recovers from a wrong code and opens a management link', async ({
  page,
}) => {
  const actions = await holdActions(page, [
    { challengeId: 'test-challenge' },
    { status: 'wrong', attemptsRemaining: 2 },
    { status: 'verified', managementToken: 'test-token' },
  ])
  await page.goto('/following?place=lafayette-parish')
  await page.getByLabel('Email address').fill('reader@example.org')
  await page.getByRole('button', { name: 'Send code' }).click()
  const code = page.getByLabel('6-digit code from your email')
  await code.fill('123456')
  await page.getByRole('button', { name: 'Confirm' }).click()
  await expect(page.getByText('Wrong code. 2 tries left.')).toBeVisible()
  await code.fill('654321')
  await page.getByRole('button', { name: 'Confirm' }).click()
  await expect(page.getByText('You are signed up.')).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Manage alerts' }),
  ).toHaveAttribute('href', '/email/manage/test-token')
  expect(actions).toHaveLength(3)
})

test('a shared parish stays in the receipt header without replacing a saved preference', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem('pp-parish', 'rapides-parish'),
  )
  await page.goto('/?place=lafayette-parish')
  await page.locator('.receipt-row h3 a').first().click()
  await expect(page).toHaveURL(/\/receipt\//)
  await expect(page.locator('.receipt-title')).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Lafayette, change parish' }),
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Alerts', exact: true }),
  ).toHaveAttribute('href', '/following?place=lafayette-parish')
  expect(await page.evaluate(() => localStorage.getItem('pp-parish'))).toBe(
    'rapides-parish',
  )
})
test('landscape alert choices stay reachable above the keyboard', async ({
  page,
}) => {
  await page.setViewportSize({ width: 667, height: 320 })
  await page.goto('/following')
  await page.getByRole('button', { name: 'Choose places and trackers' }).click()
  const done = page.getByRole('button', { name: 'Done' })
  await expect(done).toBeInViewport({ ratio: 1 })
  await page.setViewportSize({ width: 667, height: 215 })
  await page.getByRole('searchbox').fill('orleans')
  await page.getByRole('checkbox', { name: /Orleans Parish/ }).check()
  await done.click()
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(
    page.getByRole('button', { name: 'Remove Orleans Parish' }),
  ).toBeVisible()
})

test('Back waits for saved receipts before restoring a later row', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 })
  await page.goto('/')
  await page.getByText('Show more receipts').click()
  const links = page.locator('.receipt-row h3 a')
  await expect(links).toHaveCount(12)
  await links.evaluateAll((rows) =>
    localStorage.setItem(
      'pp-saved',
      JSON.stringify(rows.map((a) => a.getAttribute('href')!.split('/').pop())),
    ),
  )
  await page.goto('/?saved=true')
  await page.getByText('Show more receipts').click()
  await expect(links).toHaveCount(12)
  await links.last().click()
  await expect(page.locator('.receipt-title')).toBeVisible()
  await page.getByRole('link', { name: 'Back' }).click()
  await expect(links).toHaveCount(12)
  await expect(links.last()).toBeInViewport()
})
