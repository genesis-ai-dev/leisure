import js from '@eslint/js'
import globals from 'globals'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  // Generated Wrangler bundles, build output, and dependencies.
  globalIgnores(['**/.wrangler/**', 'dist', 'node_modules']),
  {
    extends: [js.configs.recommended],
  },
  // Node.js scripts and leisure tools.
  {
    files: ['scripts/**/*.mjs', 'leisure/*.mjs'],
    languageOptions: {
      globals: globals.node,
    },
  },
  // page.evaluate callbacks run in Chromium.
  {
    files: ['scripts/leisure-browser.mjs'],
    languageOptions: {
      globals: { document: 'readonly', innerWidth: 'readonly' },
    },
  },
  // Browser-facing leisure pages.
  {
    files: ['leisure/web/*.mjs'],
    languageOptions: {
      globals: globals.browser,
    },
  },
])
