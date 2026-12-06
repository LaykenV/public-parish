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
  await expect(page.locator('h1')).toContainText('What Louisiana')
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

test('a map pin and a money category filter the home page', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByRole('button', { name: /^Lafayette, \d+ receipts?$/ }).click()
  await expect(page).toHaveURL(/place=lafayette-parish/)
  await expect(
    page
      .getByRole('group', { name: 'Filter by place' })
      .getByRole('button', { name: 'Lafayette', pressed: true }),
  ).toBeVisible()

  const money = page.getByRole('region', { name: 'Where the money is' })
  await expect(money).toContainText('Lafayette Parish')
  await money.getByRole('listitem').first().getByRole('button').click()
  await expect(page).toHaveURL(/topic=/)
  await expect(
    page.getByRole('button', { name: /Show all topics\.$/ }),
  ).toBeVisible()
})
