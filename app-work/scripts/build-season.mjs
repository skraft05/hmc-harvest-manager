// Builds src/season into dist/assets/season.js for the main window.
// Usage: node scripts/build-season.mjs (fetches esbuild 0.25.0 through npx).
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

execFileSync(
  'npx',
  [
    '--yes',
    'esbuild@0.25.0',
    'src/season/index.js',
    '--bundle',
    '--format=iife',
    '--target=chrome130',
    '--minify',
    '--legal-comments=none',
    '--outfile=dist/assets/season.js',
  ],
  { cwd: root, stdio: 'inherit' },
)
