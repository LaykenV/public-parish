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

test('the phone menu opens funding rules and links to privacy', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 })
  await page.goto('/privacy')
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByRole('link', { name: 'How it works' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'How Public Parish works',
  )
  await page.getByRole('link', { name: 'Funding' }).click()
  await expect(page.locator('#funding')).toBeInViewport()
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(360)
  await page.getByRole('link', { name: 'privacy policy' }).click()
  await expect(page).toHaveURL(/\/privacy$/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy')
})
