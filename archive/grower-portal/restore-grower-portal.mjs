/**
 * Put the archived Grower Portal back into the app.
 *
 *   node archive/grower-portal/restore-grower-portal.mjs           # dry run
 *   node archive/grower-portal/restore-grower-portal.mjs --apply   # do it
 *
 * Run from the repository root. It:
 *  1. undoes the bundle edits in app-work/scripts/remove-grower-portal-edits.json
 *     and the source edits in source-edits.json (last step first);
 *  2. copies the archived files back to their old places under app-work/ and docs/;
 *  3. deletes the removal script and its edit list, so they don't undo this.
 * It stops before writing anything if a step's text can't be found (for
 * example, if that part of the app changed since the portal was removed);
 * then restore that piece by hand from the git tag named in README.md.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const archive = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(archive, '../..')
const appWork = path.join(root, 'app-work')
const apply = process.argv.includes('--apply')
const removalScript = path.join(appWork, 'scripts/patch-main-remove-grower-portal.mjs')
const removalEdits = path.join(appWork, 'scripts/remove-grower-portal-edits.json')

const count = (text, x) => text.split(x).length - 1
const texts = new Map()
const read = (abs) => {
  if (!texts.has(abs)) texts.set(abs, fs.readFileSync(abs, 'utf8'))
  return texts.get(abs)
}
const log = []

function undo(edits, base) {
  for (const e of [...edits].reverse()) {
    const abs = path.join(base, e.file)
    const text = read(abs)
    if (count(text, e.from) === 1 && count(text, e.to) === 0) {
      log.push(`already restored: ${e.label}`)
      continue
    }
    if (count(text, e.to) !== 1) throw new Error(`${e.label}: the removed version of this spot is not in ${e.file} any more. Restore it by hand from the git tag (README.md).`)
    texts.set(abs, text.replace(e.to, () => e.from))
    log.push(`restore: ${e.label}`)
  }
}

if (fs.existsSync(removalEdits)) undo(JSON.parse(fs.readFileSync(removalEdits, 'utf8')).edits, path.join(appWork, 'dist'))
undo(JSON.parse(fs.readFileSync(path.join(archive, 'source-edits.json'), 'utf8')).edits, appWork)

const copies = []
function collect(dir, rel = '') {
  for (const name of fs.readdirSync(path.join(dir, rel))) {
    const r = path.join(rel, name)
    if (fs.statSync(path.join(dir, r)).isDirectory()) collect(dir, r)
    else copies.push(r)
  }
}
for (const top of ['app-work', 'docs']) collect(archive, top)
for (const r of copies) log.push(`copy back: ${r}`)
log.push(`delete: ${path.relative(root, removalScript)}`, `delete: ${path.relative(root, removalEdits)}`)

if (!apply) {
  console.log(`${log.join('\n')}\n\nDry run. Nothing written. Add --apply to restore.`)
  process.exit(0)
}
for (const [abs, text] of texts) fs.writeFileSync(abs, text)
for (const r of copies) {
  const dest = path.join(root, r)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.copyFileSync(path.join(archive, r), dest)
}
fs.rmSync(removalScript, { force: true })
fs.rmSync(removalEdits, { force: true })
console.log(`${log.join('\n')}\n\nRestored. Next: npm test and npm run lint in app-work, then check the app (README.md, step 4).`)
