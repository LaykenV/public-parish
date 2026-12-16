import { existsSync, readdirSync } from 'node:fs'

import { defineConfig, loadEnv } from 'vite'
import { devtools } from '@tanstack/devtools-vite'

import { tanstackStart } from '@tanstack/react-start/plugin/vite'

import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const TRACKER_ART_WIDTHS = [160, 400, 640, 768] as const

// The tracker slugs that have artwork in public/trackers, mapped to any
// pre-generated responsive widths in public/trackers/w<width>/. A tracker
// without a file shows a drawn cover and never requests a missing image.
function trackerArtMap(): Record<string, Array<number>> {
  const folder = new URL('./public/trackers', import.meta.url)
  if (!existsSync(folder)) return {}
  const entries: Record<string, Array<number>> = {}
  for (const name of readdirSync(folder)) {
    if (!name.endsWith('.webp')) continue
    const slug = name.slice(0, -'.webp'.length)
    entries[slug] = TRACKER_ART_WIDTHS.filter((w) =>
      existsSync(new URL(`./public/trackers/w${w}/${name}`, import.meta.url)),
    )
  }
  return entries
}

const config = defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const convexUrl = Object.hasOwn(env, 'VITE_CONVEX_URL')
    ? env.VITE_CONVEX_URL
    : ''

  if (command === 'build' && !convexUrl.trim()) {
    throw new Error(
      'VITE_CONVEX_URL is required for production builds. Run `npx convex dev --once` or set it in the build environment.',
    )
  }

  return {
    resolve: { tsconfigPaths: true },
    define: { __TRACKER_ART__: JSON.stringify(trackerArtMap()) },
    environments: {
      client: {
        build: {
          rolldownOptions: {
            output: {
              codeSplitting: {
                groups: [
                  { name: 'core', tags: ['$initial'], priority: 20 },
                  {
                    name: 'shared',
                    test: /src[\\/](components|lib)[\\/]/,
                    minShareCount: 2,
                    priority: 10,
                  },
                ],
              },
            },
          },
        },
      },
    },
    plugins: [
      devtools(),
      tailwindcss(),
      tanstackStart({
        spa: {
          enabled: true,
          prerender: {
            outputPath: '/index.html',
          },
        },
      }),
      viteReact(),
    ],
  }
})

export default config
