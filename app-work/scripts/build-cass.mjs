// Builds src/cass into dist/assets/cass.js and cass.css for the main window.
// Usage: node scripts/build-cass.mjs (fetches esbuild 0.25.0 through npx).
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const run = (args) => execFileSync('npx', ['--yes', 'esbuild@0.25.0', ...args], { cwd: root, stdio: 'inherit' })

run([
  'src/cass/index.jsx',
  '--bundle',
  '--format=iife',
  '--jsx=transform',
  '--jsx-factory=h',
  '--jsx-fragment=Fragment',
  '--target=chrome130',
  '--minify',
  '--legal-comments=none',
  '--outfile=dist/assets/cass.js',
])
run(['src/cass/cass.css', '--minify', '--outfile=dist/assets/cass.css'])
