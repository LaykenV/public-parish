import { defineConfig } from 'vite'

// Serves the built static site the way Convex hosting does: files from
// dist/client and index.html for every app path. No server rendering.
export default defineConfig({
  appType: 'spa',
  build: { outDir: 'dist/client' },
})
