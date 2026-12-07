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

test('the hero holds the headline and the map, and the filters sit in Receipts', async ({
  page,
}) => {
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: 'Across Louisiana' }),
  ).toBeVisible()
  await expect(page.getByText('Where the money is')).toHaveCount(0)
  // One row of place pills, under the Receipts title.
  await expect(
    page.getByRole('group', { name: 'Filter by place' }),
  ).toHaveCount(1)
  const receipts = page.locator('#receipts')
  await expect(
    receipts.getByRole('heading', { name: 'Receipts' }),
  ).toBeVisible()
  await expect(
    receipts
      .getByRole('group', { name: 'Filter by place' })
      .getByRole('button', { name: 'All Louisiana', pressed: true }),
  ).toBeVisible()
  await expect(
    receipts
      .getByRole('group', { name: 'Filter by topic' })
      .getByRole('button'),
  ).not.toHaveCount(0)
})

test('a map pin shows that parish right under the hero', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /^Lafayette, \d+ receipts?$/ }).click()
  await expect(page).toHaveURL(/place=lafayette-parish/)
  await expect(
    page.getByRole('heading', { name: 'Across Louisiana' }),
  ).toHaveCount(0)
  const receipts = page.locator('#receipts')
  await expect(receipts.getByText('Showing Lafayette Parish')).toBeVisible()
  await expect(
    receipts
      .getByRole('group', { name: 'Filter by place' })
      .getByRole('button', { name: 'Lafayette', pressed: true }),
  ).toBeVisible()

  const topics = receipts.getByRole('group', { name: 'Filter by topic' })
  await topics.getByRole('button').first().click()
  await expect(page).toHaveURL(/topic=/)
  await expect(topics.getByRole('button', { pressed: true })).toHaveCount(1)

  await receipts.getByRole('button', { name: 'Show all Louisiana' }).click()
  await expect(page).not.toHaveURL(/place=/)
  await expect(
    page.getByRole('heading', { name: 'Across Louisiana' }),
  ).toBeVisible()
})

test('a place pill hides the trackers and stays where it was pressed', async ({
  page,
}) => {
  await page.goto('/')
  // Measure once the page has settled. The trackers, the receipts, and the
  // map can each land between the two readings and move the row for a
  // reason other than the tap.
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0, {
    timeout: 20_000,
  })
  const pills = page.getByRole('group', { name: 'Filter by place' })
  await expect
    .poll(
      async () => {
        const first = await pills.evaluate(
          (row) => row.getBoundingClientRect().top + window.scrollY,
        )
        await page.waitForTimeout(250)
        const second = await pills.evaluate(
          (row) => row.getBoundingClientRect().top + window.scrollY,
        )
        return first === second
      },
      { timeout: 20_000 },
    )
    .toBe(true)
  await pills.scrollIntoViewIfNeeded()
  const before = (await pills.boundingBox())?.y
  await pills.getByRole('button', { name: 'Rapides' }).click()
  await expect(page).toHaveURL(/place=rapides-parish/)
  await expect(
    page.getByRole('heading', { name: 'Across Louisiana' }),
  ).toHaveCount(0)
  await expect(page.getByText('Showing Rapides Parish')).toBeVisible()
  const after = (await pills.boundingBox())?.y
  expect(Math.abs((after ?? 0) - (before ?? 0))).toBeLessThanOrEqual(2)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('a map pin brings that parish\u2019s receipts into view', async ({
    page,
  }) => {
    await page.goto('/')
    const strip = page.getByText('Showing Lafayette Parish')
    await page.getByRole('button', { name: /^Lafayette, \d+ receipts?$/ }).tap()
    await expect(strip).toBeInViewport()
    await expect(
      page.locator('#receipts').getByRole('heading', { name: 'Receipts' }),
    ).toBeInViewport()
  })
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
    ask.getByRole('button', { name: 'What happens next?' }),
  ).toBeVisible()
  await expect(ask.getByRole('button', { name: 'Ask' })).toBeDisabled()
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
