import { execSync } from 'node:child_process'

import { defineConfig, devices } from '@playwright/test'

// Pick a free port once. Workers read the same value from the environment.
process.env.E2E_PORT ??= execSync(
  `node -e "const s=require('net').createServer().listen(0,()=>{console.log(s.address().port);s.close()})"`,
)
  .toString()
  .trim()
const port = Number(process.env.E2E_PORT)

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  retries: 0,
  reporter: 'list',
  timeout: 60_000,
  use: {
    baseURL: `http://localhost:${port}`,
    ...devices['Desktop Chrome'],
  },
  webServer: {
    command: `npm run build && npx vite preview --config e2e/vite.preview.config.ts --port ${port} --strictPort`,
    url: `http://localhost:${port}/`,
    reuseExistingServer: false,
    timeout: 180_000,
  },
})
