/**
 * Copy the pages, styles, script, pictures, and demo video into public/.
 * The host serves that directory after the build. Server source stays
 * beside it so the app can run, and is not part of what visitors fetch.
 */
import { cp, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dest = process.env.PUBLIC_DIR
  ? path.resolve(process.env.PUBLIC_DIR)
  : path.join(root, 'public')

const files = [
  'index.html',
  'question.html',
  'feature.html',
  'review.html',
  'trial.html',
  'privacy.html',
  'owner.html',
  'robots.txt',
  'sitemap.xml',
  'styles.css',
  'site.js',
  'owner.js',
  'simple-harvest-icon.jpg',
]

await rm(dest, { recursive: true, force: true })
await mkdir(dest, { recursive: true })
for (const name of files) {
  await cp(path.join(root, name), path.join(dest, name))
}
await cp(path.join(root, 'shots'), path.join(dest, 'shots'), { recursive: true })
await cp(path.join(root, 'media'), path.join(dest, 'media'), { recursive: true })
