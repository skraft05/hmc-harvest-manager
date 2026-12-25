/**
 * "Recall contracts" reconnects contracts to growers already on file.
 *
 * It used to match by name only and add an inactive copy with a new id when the
 * name had changed. Now a grower is matched by its own id, then by name (an
 * active one first). One that is no longer on file comes back active, under its
 * original id, so its other records find it again.
 *
 * Exact-text replacement on the shipped main bundle; each anchor must match
 * once, safe to run again.
 *
 *   node scripts/patch-main-recall-growers.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const html = readFileSync(path.join(root, 'dist/index.html'), 'utf8')
const entry = html.match(/src="\.\/assets\/(main-[\w-]+\.js)"/)?.[1]
if (!entry) throw new Error('dist/index.html does not load a main-*.js bundle')
const file = path.join(root, 'dist/assets', entry)
const code = readFileSync(file, 'utf8')

const from =
  'let n=t.find(t=>t.name.trim().toLowerCase()===e.name.trim().toLowerCase());if(n)o.set(e.id,n.id),n.active;else{let n=fn(`g`);o.set(e.id,n),t.push(bn({...e,id:n,active:!1,inactiveAt:new Date().toISOString()}))}'
const to =
  'let r=t.filter(t=>t.name.trim().toLowerCase()===e.name.trim().toLowerCase()),n=t.find(t=>t.id===e.id)||r.find(e=>e.active!==!1)||r[0];if(n)o.set(e.id,n.id);else{let n=e.id||fn(`g`);o.set(e.id,n),t.push(bn({...e,id:n,active:!0,inactiveAt:void 0}))}'

if (code.includes(to)) console.log('recall growers: already patched')
else {
  if (code.split(from).length !== 2) throw new Error(`recall growers: anchor must match once in ${entry}`)
  writeFileSync(file, code.replace(from, () => to))
  console.log('recall growers: patched')
}
