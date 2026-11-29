/**
 * Copy the pages, styles, script, pictures, and demo video into public/.
 * The server modules stay beside this script so the app can run. They
 * export route handlers, so the host does not hand those files to a visitor.
 */
import { cp, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export async function GET() {
  return new Response('Not found.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dest = process.env.PUBLIC_DIR
  ? path.resolve(process.env.PUBLIC_DIR)
  : path.join(root, 'public')

const files = [
  'index.html',
  'question.html',
  'feature.html',
  'review.html',
  'styles.css',
  'site.js',
  'simple-harvest-icon.jpg',
]

async function main() {
  await rm(dest, { recursive: true, force: true })
  await mkdir(dest, { recursive: true })
  for (const name of files) {
    await cp(path.join(root, name), path.join(dest, name))
  }
  await cp(path.join(root, 'shots'), path.join(dest, 'shots'), { recursive: true })
  await cp(path.join(root, 'media'), path.join(dest, 'media'), { recursive: true })
}

const entry = process.argv[1]
if (entry && import.meta.url === pathToFileURL(path.resolve(entry)).href) {
  await main()
}
