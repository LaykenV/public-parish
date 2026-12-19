//  @ts-check

import { tanstackConfig } from '@tanstack/eslint-config'
import typescriptEslint from 'typescript-eslint'

export default [
  ...tanstackConfig,
  {
    plugins: {
      '@typescript-eslint': typescriptEslint.plugin,
    },
    rules: {
      'import/no-cycle': 'off',
      'import/order': 'off',
      'sort-imports': 'off',
      '@typescript-eslint/array-type': 'off',
      '@typescript-eslint/require-await': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'pnpm/json-enforce-catalog': 'off',
    },
  },
  {
    ignores: [
      'eslint.config.js',
      'prettier.config.js',
      'convex/_generated/**',
      'src/routeTree.gen.ts',
      'newsroom/dist/**',
      'newsroom/vitest.config.ts',
      'research/private/**',
    ],
  },
]
