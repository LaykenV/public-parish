import { expect, test } from '@playwright/test'

import { SOURCES } from '../convex/sources/registry'
import { CONTACT_EMAIL, PLACES, PLACE_LABELS } from '../src/lib/labels'

test('the footer leads to local sources, gaps and corrections', async ({
  page,
}) => {
  await page.goto('/privacy')
  await page
    .getByRole('contentinfo')
    .getByRole('link', { name: 'How Public Parish works' })
    .click()
  await expect(page).toHaveURL(/\/about$/)
  const place = page.getByRole('combobox', {
    name: 'Look up sources by parish or state',
  })
  await place.selectOption('lafayette-parish')
  await expect(
    page.getByText('Lafayette Parish School Board', { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'School Board agendas and minutes' }),
  ).toHaveAttribute('href', /^https:\/\//)

  await expect(
    page.getByRole('link', { name: 'Council meeting items' }),
  ).toHaveAttribute('href', 'https://apps.lafayettela.gov/obcouncil/')
  await place.selectOption('orleans-parish')
  await expect(
    page.getByRole('link', {
      name: 'City Council, Utility, and Budget meetings',
    }),
  ).toHaveAttribute('href', 'https://council.nola.gov/meetings/')

  // This list shrinks as local sources come online.
  const gap = PLACES.find(
    (key) => !SOURCES.some((source) => source.jurisdictionSlug === key),
  )
  if (gap) {
    await place.selectOption(gap)
    await expect(
      page.getByText(`no local sources listed for ${PLACE_LABELS[gap]}`),
    ).toBeVisible()
    await expect(
      page.getByText('Lafayette Parish School Board', { exact: true }),
    ).toHaveCount(0)
  }
  await place.selectOption('louisiana')
  await expect(page).toHaveURL(/place=louisiana/)
  await page.reload()
  await expect(
    page.getByText('Louisiana Public Service Commission', { exact: true }),
  ).toBeVisible()
  await page.getByRole('link', { name: 'Corrections' }).click()
  await expect(page.locator('#corrections')).toBeInViewport()
  await expect(page.getByRole('link', { name: CONTACT_EMAIL })).toHaveAttribute(
    'href',
    `mailto:${CONTACT_EMAIL}`,
  )
})

test('a shared footer link keeps partial coverage and the right agency links', async ({
  page,
  browser,
}) => {
  await page.goto('/privacy?place=rapides-parish')
  await page.getByRole('link', { name: 'How Public Parish works' }).click()
  await expect(page).toHaveURL(/about\?place=rapides-parish/)
  const other = await browser.newPage()
  try {
    await other.goto(page.url())
    await expect(other.getByRole('combobox')).toHaveValue('rapides-parish')
    await expect(other.getByText(/Pineville City Council/)).toContainText(
      'Rapides Parish School Board',
    )
    await expect(
      other.getByRole('link', { name: 'Alexandria City Council agendas' }),
    ).toHaveAttribute('href', /^https:\/\/www\.cityofalexandriala\.com\//)
    await expect(
      other.getByRole('link', { name: 'Rapides Parish Police Jury' }),
    ).toHaveAttribute(
      'href',
      /^https:\/\/rppj\.com\/\d{4}-police-jury-meetings\//,
    )
  } finally {
    await other.close()
  }
})

test('looking up another parish keeps the reader’s parish for Ask and Alerts', async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem('pp-parish', 'lafayette-parish'),
  )
  await page.goto('/about#coverage')
  await expect(page.getByRole('combobox')).toHaveValue('lafayette-parish')
  await expect(page).toHaveURL(/about\?place=lafayette-parish#coverage/)
  await page.getByRole('combobox').selectOption('acadia-parish')
  await expect(page).toHaveURL(/about\?place=acadia-parish#coverage/)
  await expect(
    page.getByRole('button', { name: 'Lafayette, change parish' }),
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Alerts', exact: true }),
  ).toHaveAttribute('href', '/following?place=lafayette-parish')
  await page.getByRole('banner').getByText('Ask').click()
  await expect(page.locator('.ask-scope')).toContainText('Lafayette Parish')
  await page.reload()
  await expect(page.getByRole('combobox')).toHaveValue('acadia-parish')
  await expect(
    page.getByRole('button', { name: 'Lafayette, change parish' }),
  ).toBeVisible()
})

test('the archive link keeps the Louisiana year on New Year’s Eve', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2027-01-01T02:00:00Z'))
  await page.goto('/about?place=rapides-parish')
  await expect(
    page.getByRole('link', { name: 'Rapides Parish Police Jury (2026)' }),
  ).toHaveAttribute('href', 'https://rppj.com/2026-police-jury-meetings/')
  await expect(
    page.getByRole('link', { name: 'Agency site for other dates' }),
  ).toHaveAttribute('href', 'https://rppj.com/')
})

test('the phone menu identifies the operator and links to privacy', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 })
  await page.goto('/privacy')
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByRole('link', { name: 'How it works' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'How Public Parish works',
  )
  await page.getByRole('link', { name: 'Who runs it' }).click()
  await expect(page.locator('#funding')).toBeInViewport()
  await expect(page.locator('#funding')).toContainText('Google Cloud credits')
  await expect(page.locator('main')).not.toContainText(
    /sponsor|donate|supporters/i,
  )
  await expect(page.locator('#corrections')).toContainText(
    'Replies to email alerts go to Ask',
  )
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(360)
  await page.getByRole('link', { name: 'privacy policy' }).click()
  await expect(page).toHaveURL(/\/privacy$/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy')
})
