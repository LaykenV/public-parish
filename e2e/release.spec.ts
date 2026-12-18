import { readFileSync, writeFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'

// Only the disposable backend in v2-restore-drill.sh has these records.
// Keep the tests out of the ordinary dev smoke suite.
const url = process.env.V2_TEST_BACKEND
if (url) {
  if (
    !/^http:\/\/127\.0\.0\.1:\d{4,5}$/.test(url) ||
    url !== process.env.VITE_CONVEX_URL
  )
    throw new Error('Use the isolated release drill.')
  const file = process.env.V2_TEST_RECEIPT!
  const restored = process.env.V2_TEST_STAGE === 'restored'
  test(
    restored
      ? 'a previously shared link survives rollback'
      : 'a reviewed decision has evidence and a choice of alerts',
    async ({ page }) => {
      const errors: string[] = []
      const messages: unknown[] = []
      page.on('pageerror', (err) => errors.push(err.message))
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text())
      })
      await page.route('**/*', (route) => {
        const { hostname } = new URL(route.request().url())
        return ['localhost', '127.0.0.1'].includes(hostname)
          ? route.continue()
          : route.abort()
      })
      await page.routeWebSocket(/.*/, (socket) => {
        expect(new URL(socket.url()).host).toBe(new URL(url).host)
        const server = socket.connectToServer()
        socket.onMessage((raw) => {
          const request = JSON.parse(String(raw))
          if (request.type === 'Action' || request.type === 'Mutation') {
            messages.push(request)
            return
          }
          server.send(raw)
        })
      })
      await page.setViewportSize({ width: 375, height: 812 })
      if (restored) {
        const { path, headline } = JSON.parse(readFileSync(file, 'utf8'))
        expect(path).toMatch(/^\/receipt\/decision-[a-z0-9-]+$/)
        await page.goto(path)
        await expect(page.locator('h1')).toHaveText(headline)
        await expect(
          page.getByText(/Archived record · Last verified/),
        ).toBeVisible()
        await expect(page.getByText('Follow this question')).toHaveCount(0)
        await expect(
          page.getByRole('button', { name: 'Ask about this record' }),
        ).toHaveCount(0)
        expect(messages).toEqual([])
      } else {
        await page.goto('/')
        const first = page.locator('main a[href^="/receipt/decision-"]').first()
        await first.click()
        await expect(
          page.getByRole('heading', { name: 'Evidence', exact: true }),
        ).toBeVisible()
        await expect(
          page.getByRole('link', { name: 'Open official record' }).first(),
        ).toBeVisible()
        const path = new URL(page.url()).pathname
        expect(path).toMatch(/^\/receipt\/decision-[a-z0-9-]+$/)
        const headline = await page.locator('h1').innerText()
        writeFileSync(file, JSON.stringify({ path, headline }), { mode: 0o600 })
        await expect(page.getByText(/Question alerts are paused/)).toBeVisible()
        await page.getByText('Follow this question', { exact: true }).click()
        const follow = page
          .locator('details[open]')
          .filter({ hasText: 'Follow this question' })
        const send = follow.getByRole('button', { name: 'Send code' })
        await expect(send).toBeDisabled()
        await follow.getByRole('checkbox', { name: /An outcome/ }).check()
        await follow.getByRole('checkbox', { name: /A correction/ }).check()
        await follow.getByText('Weekly', { exact: true }).click()
        await expect(
          follow.getByRole('radio', { name: /^Weekly/ }),
        ).toBeChecked()
        await follow.getByLabel('Email address').fill('reader@example.org')
        expect(messages).toEqual([])
        await send.click()
        await expect.poll(() => messages.length).toBe(1)
        expect(messages[0]).toMatchObject({
          type: 'Action',
          args: [
            {
              targetType: 'matter',
              targetKey: path.slice('/receipt/decision-'.length),
              cadence: 'weekly',
              changes: ['outcome', 'correction'],
            },
          ],
        })
      }
      for (const width of [375, 1440]) {
        await page.setViewportSize({ width, height: 812 })
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth,
          ),
        ).toBeLessThanOrEqual(0)
      }
      expect(errors).toEqual([])
    },
  )
}
