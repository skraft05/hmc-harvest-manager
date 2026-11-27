/**
 * Take the Grower Portal out of the shipped HMC bundle and index.html.
 *
 * The exact edits live in remove-grower-portal-edits.json, applied in order.
 * Each step replaces `from` with `to`; both carry enough surrounding text to be
 * unique, so a step is either still to do (`from` found once) or already done
 * (`from` gone, `to` found once). Anything else stops with an error.
 *
 * The portal itself is kept in archive/grower-portal/ (README there explains
 * how to bring it back; restore-grower-portal.mjs runs these steps backwards).
 *
 * Run from app-work: node scripts/patch-main-remove-grower-portal.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(here, '../dist')
const { edits } = JSON.parse(fs.readFileSync(path.join(here, 'remove-grower-portal-edits.json'), 'utf8'))

const count = (text, x) => text.split(x).length - 1
const texts = new Map()
const changes = []

for (const e of edits) {
  if (!texts.has(e.file)) texts.set(e.file, fs.readFileSync(path.join(dist, e.file), 'utf8'))
  const text = texts.get(e.file)
  const pending = count(text, e.from)
  if (pending === 1) {
    texts.set(e.file, text.replace(e.from, () => e.to))
    changes.push(`patched: ${e.label}`)
  } else if (pending === 0 && count(text, e.to) === 1) {
    changes.push(`already applied: ${e.label}`)
  } else {
    throw new Error(`${e.label}: expected the original text once (found ${pending}) or the result once in ${e.file}`)
  }
}

for (const [file, text] of texts) {
  const abs = path.join(dist, file)
  if (fs.readFileSync(abs, 'utf8') !== text) fs.writeFileSync(abs, text)
}
console.log(changes.join('\n'))
