/// <reference types="vite/client" />

// Every Convex module, for convex-test. Test files are left out.
export const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts'])
