/**
 * Grower Portal credentials, feed encryption and sign-in.
 *
 * Every function here is copied, as source text, into the shared chunk the
 * main window and grower.html both load (scripts/patch-main-portal-security.mjs).
 * So a function may only use its own arguments, the Web Crypto / fetch / URL
 * globals, and the other hmcPortal functions in this file.
 *
 * How it fits together:
 *  - The office sets a password (8+ characters) for a grower that has an
 *    access code. The app derives a 256-bit key with PBKDF2-SHA256
 *    (600,000 rounds, random per-grower salt) from access code + password and
 *    keeps only that key record. The password itself is never stored.
 *  - Publishing encrypts each grower's snapshot (ChaCha20 + HMAC-SHA256,
 *    plain JavaScript so it also runs on plain-HTTP pages) with that key and
 *    writes a feed file for the LAN server. The file has no names, access
 *    codes or contract names: only a hash of the access code, the salt, a
 *    verifier, and the ciphertext.
 *  - The LAN server never hands the feed out. A phone asks for the salt for an
 *    access code, derives the key, and sends a proof (a hash of the key). The
 *    server checks the proof against the verifier, counts failures and locks
 *    out repeated wrong tries, and only then returns that grower's ciphertext.
 */

'use strict'

function hmcPortalNormCode(code) {
  return String(code == null ? '' : code).toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 32)
}

function hmcPortalHex(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let out = ''
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0')
  return out
}

function hmcPortalUnhex(hex) {
  const s = String(hex == null ? '' : hex)
  if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('Bad hex value.')
  const out = new Uint8Array(s.length / 2)
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16)
  return out
}

function hmcPortalRandomHex(bytes) {
  const b = new Uint8Array(bytes)
  globalThis.crypto.getRandomValues(b)
  return hmcPortalHex(b)
}

/** Uniform integer in [0, n) without modulo bias. */
function hmcPortalRandomInt(n) {
  const limit = Math.floor(0x100000000 / n) * n
  const b = new Uint32Array(1)
  for (;;) {
    globalThis.crypto.getRandomValues(b)
    if (b[0] < limit) return b[0] % n
  }
}

function hmcPortalUtf8(text) {
  return new TextEncoder().encode(String(text))
}

/*
 * SHA-256, HMAC-SHA256, PBKDF2 and ChaCha20 in plain JavaScript. Browsers turn
 * off Web Crypto (crypto.subtle) on plain-HTTP pages that are not localhost,
 * which is every phone opening the LAN link, so the grower page cannot rely on
 * it. Checked against the RFC test vectors and Node's crypto in the tests.
 */
function hmcPortalSha256K() {
  if (!hmcPortalSha256K.k) {
    hmcPortalSha256K.k = new Int32Array([
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ])
  }
  return hmcPortalSha256K.k
}

function hmcPortalSha256Init() {
  return new Int32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
}

/** One 64-byte block: w[0..15] holds the block as big-endian words; w[16..63] is scratch. */
function hmcPortalSha256Compress(st, w) {
  const k = hmcPortalSha256K()
  for (let i = 16; i < 64; i += 1) {
    const x = w[i - 15]
    const y = w[i - 2]
    const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)
    const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)
    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0
  }
  let a = st[0]
  let b = st[1]
  let c = st[2]
  let d = st[3]
  let e = st[4]
  let f = st[5]
  let g = st[6]
  let h = st[7]
  for (let i = 0; i < 64; i += 1) {
    const t1 = (h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + k[i] + w[i]) | 0
    const t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) ^ (a & c) ^ (b & c))) | 0
    h = g
    g = f
    f = e
    e = (d + t1) | 0
    d = c
    c = b
    b = a
    a = (t1 + t2) | 0
  }
  st[0] = (st[0] + a) | 0
  st[1] = (st[1] + b) | 0
  st[2] = (st[2] + c) | 0
  st[3] = (st[3] + d) | 0
  st[4] = (st[4] + e) | 0
  st[5] = (st[5] + f) | 0
  st[6] = (st[6] + g) | 0
  st[7] = (st[7] + h) | 0
}

/** Hash `bytes` onto state `st`, which has already absorbed `prefixLen` bytes (whole blocks). */
function hmcPortalSha256Run(st, bytes, prefixLen) {
  const n = bytes.length
  const padded = new Uint8Array(((n + 9 + 63) >> 6) << 6)
  padded.set(bytes)
  padded[n] = 0x80
  const bits = (n + prefixLen) * 8
  const hi = Math.floor(bits / 0x100000000)
  const lo = bits >>> 0
  const L = padded.length
  padded[L - 8] = hi >>> 24
  padded[L - 7] = hi >>> 16
  padded[L - 6] = hi >>> 8
  padded[L - 5] = hi
  padded[L - 4] = lo >>> 24
  padded[L - 3] = lo >>> 16
  padded[L - 2] = lo >>> 8
  padded[L - 1] = lo
  const w = new Int32Array(64)
  for (let off = 0; off < L; off += 64) {
    for (let i = 0; i < 16; i += 1) {
      const j = off + i * 4
      w[i] = (padded[j] << 24) | (padded[j + 1] << 16) | (padded[j + 2] << 8) | padded[j + 3]
    }
    hmcPortalSha256Compress(st, w)
  }
  return st
}

function hmcPortalSha256Out(st) {
  const out = new Uint8Array(32)
  for (let i = 0; i < 8; i += 1) {
    out[i * 4] = st[i] >>> 24
    out[i * 4 + 1] = st[i] >>> 16
    out[i * 4 + 2] = st[i] >>> 8
    out[i * 4 + 3] = st[i]
  }
  return out
}

function hmcPortalSha256(bytes) {
  return hmcPortalSha256Out(hmcPortalSha256Run(hmcPortalSha256Init(), bytes, 0))
}

async function hmcPortalSha256Hex(text) {
  return hmcPortalHex(hmcPortalSha256(hmcPortalUtf8(text)))
}

/** HMAC-SHA256 inner and outer states after the padded key block. */
function hmcPortalHmacStates(key) {
  const block = new Uint8Array(64)
  block.set(key.length > 64 ? hmcPortalSha256(key) : key)
  const w = new Int32Array(64)
  const states = []
  for (const pad of [0x36, 0x5c]) {
    for (let i = 0; i < 16; i += 1) {
      const j = i * 4
      w[i] = ((block[j] ^ pad) << 24) | ((block[j + 1] ^ pad) << 16) | ((block[j + 2] ^ pad) << 8) | (block[j + 3] ^ pad)
    }
    const st = hmcPortalSha256Init()
    hmcPortalSha256Compress(st, w)
    states.push(st)
  }
  return { inner: states[0], outer: states[1] }
}

function hmcPortalHmac(key, msg) {
  const { inner, outer } = hmcPortalHmacStates(key)
  const ih = hmcPortalSha256Out(hmcPortalSha256Run(inner, msg, 64))
  return hmcPortalSha256Out(hmcPortalSha256Run(outer, ih, 64))
}

/** PBKDF2-HMAC-SHA256 with a 32-byte output. */
function hmcPortalPbkdf2(password, salt, iterations) {
  const { inner, outer } = hmcPortalHmacStates(password)
  const msg = new Uint8Array(salt.length + 4)
  msg.set(salt)
  msg[salt.length + 3] = 1
  const first = hmcPortalSha256Run(new Int32Array(outer), hmcPortalSha256Out(hmcPortalSha256Run(new Int32Array(inner), msg, 64)), 64)
  const acc = new Int32Array(first)
  const cur = new Int32Array(first)
  const st = new Int32Array(8)
  const w = new Int32Array(64)
  for (let n = 1; n < iterations; n += 1) {
    for (let i = 0; i < 8; i += 1) w[i] = cur[i]
    w[8] = 0x80000000 | 0
    for (let i = 9; i < 15; i += 1) w[i] = 0
    w[15] = 768
    st.set(inner)
    hmcPortalSha256Compress(st, w)
    for (let i = 0; i < 8; i += 1) w[i] = st[i]
    w[8] = 0x80000000 | 0
    for (let i = 9; i < 15; i += 1) w[i] = 0
    w[15] = 768
    st.set(outer)
    hmcPortalSha256Compress(st, w)
    for (let i = 0; i < 8; i += 1) {
      cur[i] = st[i]
      acc[i] ^= st[i]
    }
  }
  return hmcPortalSha256Out(acc)
}

/** ChaCha20 (RFC 8439): 32-byte key, 12-byte nonce, block counter starting at `counter`. */
function hmcPortalChacha20(key, nonce, data, counter) {
  const le = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)
  const st = new Uint32Array(16)
  st[0] = 0x61707865
  st[1] = 0x3320646e
  st[2] = 0x79622d32
  st[3] = 0x6b206574
  for (let i = 0; i < 8; i += 1) st[4 + i] = le(key, i * 4)
  st[12] = counter
  for (let i = 0; i < 3; i += 1) st[13 + i] = le(nonce, i * 4)
  const x = new Uint32Array(16)
  const q = (a, b, c, d) => {
    x[a] += x[b]
    x[d] ^= x[a]
    x[d] = (x[d] << 16) | (x[d] >>> 16)
    x[c] += x[d]
    x[b] ^= x[c]
    x[b] = (x[b] << 12) | (x[b] >>> 20)
    x[a] += x[b]
    x[d] ^= x[a]
    x[d] = (x[d] << 8) | (x[d] >>> 24)
    x[c] += x[d]
    x[b] ^= x[c]
    x[b] = (x[b] << 7) | (x[b] >>> 25)
  }
  const out = new Uint8Array(data.length)
  for (let off = 0; off < data.length; off += 64) {
    x.set(st)
    for (let r = 0; r < 10; r += 1) {
      q(0, 4, 8, 12)
      q(1, 5, 9, 13)
      q(2, 6, 10, 14)
      q(3, 7, 11, 15)
      q(0, 5, 10, 15)
      q(1, 6, 11, 12)
      q(2, 7, 8, 13)
      q(3, 4, 9, 14)
    }
    const n = Math.min(64, data.length - off)
    for (let i = 0; i < n; i += 1) {
      const word = (x[i >> 2] + st[i >> 2]) >>> 0
      out[off + i] = data[off + i] ^ ((word >>> ((i & 3) * 8)) & 255)
    }
    st[12] += 1
  }
  return out
}

/** '' when the password is acceptable, otherwise a plain-language reason. */
function hmcPortalPasswordProblem(password) {
  const p = String(password == null ? '' : password)
  if (!p) return 'Enter a portal password.'
  if (p !== p.trim()) return 'The password cannot start or end with a space.'
  if (p.length < 8) return 'Use at least 8 characters (a phrase of 6 or more words works well). 4-digit PINs are no longer allowed.'
  if (p.length > 128) return 'Use 128 characters or fewer.'
  const lower = p.toLowerCase()
  if (new Set(lower).size < 4) return 'That password repeats the same few characters. Pick something harder to guess.'
  if (
    /^(password|passw0rd|qwerty|qwertyui|letmein|welcome|iloveyou|harvest|farmer|grower|growers|dairy|corn|hmc|hmcportal|portal|admin)\d*[!.]?$/.test(lower) ||
    /^(.)\1*\d*$/.test(lower)
  ) {
    return 'That password is too common. Pick something harder to guess, or use Suggest strong password.'
  }
  let up = 0
  let down = 0
  for (let i = 1; i < lower.length; i += 1) {
    const d = lower.charCodeAt(i) - lower.charCodeAt(i - 1)
    if (d === 1) up += 1
    if (d === -1) down += 1
  }
  if (up >= lower.length - 2 || down >= lower.length - 2) {
    return 'That password is a simple sequence (like 12345678). Pick something harder to guess.'
  }
  return ''
}

/** Easy to read aloud and type on a phone: xxxx-xxxx-xxxx (about 59 bits). */
function hmcPortalGeneratePassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'
  for (;;) {
    let s = ''
    for (let i = 0; i < 12; i += 1) {
      if (i && i % 4 === 0) s += '-'
      s += alphabet[hmcPortalRandomInt(alphabet.length)]
    }
    if (!hmcPortalPasswordProblem(s)) return s
  }
}

/** Random access code (no name inside it): XXXX-XXXX. */
function hmcPortalGenerateAccessCode() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
  let s = ''
  for (let i = 0; i < 8; i += 1) {
    if (i === 4) s += '-'
    s += alphabet[hmcPortalRandomInt(alphabet.length)]
  }
  return s
}

/** PBKDF2-SHA256 over access code + password. Returns the 256-bit key as hex. */
async function hmcPortalDeriveKey(code, password, saltHex, iterations) {
  const rounds = Number(iterations)
  if (!Number.isInteger(rounds) || rounds < 100000 || rounds > 10000000) throw new Error('Unsupported key strength.')
  const salt = hmcPortalUnhex(saltHex)
  if (salt.length < 16) throw new Error('Salt is too short.')
  const secret = hmcPortalUtf8(`${hmcPortalNormCode(code)}\n${String(password == null ? '' : password).normalize('NFC')}`)
  const subtle = globalThis.crypto && globalThis.crypto.subtle
  if (subtle) {
    const material = await subtle.importKey('raw', secret, 'PBKDF2', false, ['deriveBits'])
    return hmcPortalHex(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, material, 256))
  }
  await new Promise((resolve) => setTimeout(resolve, 0))
  return hmcPortalHex(hmcPortalPbkdf2(secret, salt, rounds))
}

/** What the office computer keeps for a grower: never the password. */
async function hmcPortalMakeRecord(code, password, opts) {
  const c = hmcPortalNormCode(code)
  if (!c) throw new Error('Set an access code before saving a portal password.')
  const problem = hmcPortalPasswordProblem(password)
  if (problem) throw new Error(problem)
  const iterations = Math.max(100000, Math.floor(Number(opts && opts.iterations) || 600000))
  const salt = hmcPortalRandomHex(16)
  const key = await hmcPortalDeriveKey(c, password, salt, iterations)
  return { v: 3, code: c, salt, iterations, key, setAt: new Date().toISOString() }
}

/** The grower's key record, or null when unset or made for a different access code. */
function hmcPortalKeyFor(vault, grower) {
  if (!vault || !grower) return null
  const rec = vault[grower.id]
  if (!rec || rec.v !== 3 || typeof rec.key !== 'string' || rec.key.length !== 64) return null
  const code = hmcPortalNormCode(grower.portalAccessCode)
  return code && rec.code === code ? rec : null
}

async function hmcPortalLookup(code) {
  return hmcPortalSha256Hex(`hmc-portal-code:${hmcPortalNormCode(code)}`)
}

async function hmcPortalProof(keyHex) {
  return hmcPortalSha256Hex(`hmc-portal-proof:${keyHex}`)
}

async function hmcPortalVerifier(proofHex) {
  return hmcPortalSha256Hex(`hmc-portal-verifier:${proofHex}`)
}

/** Separate cipher and MAC keys from the grower key, and the tag over nonce + ciphertext. */
function hmcPortalSealParts(keyHex, nonce, ct) {
  const key = hmcPortalUnhex(keyHex)
  if (key.length !== 32) throw new Error('Bad portal key.')
  const head = hmcPortalUtf8('hmc-portal-v3:')
  const msg = new Uint8Array(head.length + nonce.length + ct.length)
  msg.set(head)
  msg.set(nonce, head.length)
  msg.set(ct, head.length + nonce.length)
  return {
    encKey: hmcPortalHmac(key, hmcPortalUtf8('hmc-portal-enc')),
    tag: hmcPortalHmac(hmcPortalHmac(key, hmcPortalUtf8('hmc-portal-mac')), msg),
  }
}

/** ChaCha20 + HMAC-SHA256 (encrypt-then-MAC). ciphertext hex = data + 32-byte tag. */
async function hmcPortalEncrypt(keyHex, value) {
  const nonce = hmcPortalUnhex(hmcPortalRandomHex(12))
  const { encKey } = hmcPortalSealParts(keyHex, nonce, new Uint8Array(0))
  const ct = hmcPortalChacha20(encKey, nonce, hmcPortalUtf8(JSON.stringify(value)), 1)
  const { tag } = hmcPortalSealParts(keyHex, nonce, ct)
  return { iv: hmcPortalHex(nonce), ciphertext: hmcPortalHex(ct) + hmcPortalHex(tag) }
}

async function hmcPortalDecrypt(keyHex, ivHex, ciphertextHex) {
  const nonce = hmcPortalUnhex(ivHex)
  const all = hmcPortalUnhex(ciphertextHex)
  if (nonce.length !== 12 || all.length < 32) throw new Error('Bad portal data.')
  const ct = all.subarray(0, all.length - 32)
  const given = all.subarray(all.length - 32)
  const { encKey, tag } = hmcPortalSealParts(keyHex, nonce, ct)
  let diff = 0
  for (let i = 0; i < 32; i += 1) diff |= tag[i] ^ given[i]
  if (diff) throw new Error('Portal data did not check out.')
  return JSON.parse(new TextDecoder().decode(hmcPortalChacha20(encKey, nonce, ct, 1)))
}

/**
 * Feed file for the LAN server (version 3). `snapshotFor(grower)` builds the
 * grower's view-only snapshot. Entries are shuffled so their order says
 * nothing about who is who.
 */
async function hmcPortalBuildFeed(input, snapshotFor) {
  const vault = (input && input.keysByGrowerId) || {}
  const company = (input && input.company) || {}
  const out = []
  for (const grower of (input && input.growers) || []) {
    if (!grower || !grower.portalEnabled) continue
    const rec = hmcPortalKeyFor(vault, grower)
    if (!rec) continue
    const enc = await hmcPortalEncrypt(rec.key, snapshotFor(grower))
    out.push({
      lookup: await hmcPortalLookup(rec.code),
      salt: rec.salt,
      iterations: rec.iterations,
      verifier: await hmcPortalVerifier(await hmcPortalProof(rec.key)),
      iv: enc.iv,
      ciphertext: enc.ciphertext,
    })
  }
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = hmcPortalRandomInt(i + 1)
    const t = out[i]
    out[i] = out[j]
    out[j] = t
  }
  return {
    version: 3,
    operationName: String(company.legalName || company.shortName || '').trim().slice(0, 200),
    recoveryEmail: String(company.email || '').trim().slice(0, 254),
    publishedAt: new Date().toISOString(),
    growers: out,
  }
}

/**
 * One-time move off the old plain-text PIN vault. Plain-text entries that meet
 * the password rules become key records; shorter ones (4-digit PINs) are
 * dropped and listed in resetIds so the office is told to set a new password.
 */
async function hmcPortalUpgradeVault(state, opts) {
  const plain = (state && state.portalPinVault) || {}
  const growers = (state && state.growers) || []
  const added = {}
  const resetIds = []
  const ids = Object.keys(plain)
  for (const id of ids) {
    const pin = String(plain[id] == null ? '' : plain[id]).trim()
    const grower = growers.find((g) => g && g.id === id)
    if (!grower || !pin) continue
    if (!hmcPortalPasswordProblem(pin) && hmcPortalNormCode(grower.portalAccessCode)) {
      added[id] = await hmcPortalMakeRecord(grower.portalAccessCode, pin, opts)
    } else {
      resetIds.push(id)
    }
  }
  const clearFeedUrl = /filebin\.net/i.test(String((state && state.portalFeedUrl) || ''))
  return { changed: ids.length > 0 || clearFeedUrl, added, migratedIds: Object.keys(added), resetIds, clearFeedUrl }
}

function hmcPortalEscapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Email the office sends a grower after a reset (only to the address on file). */
function hmcPortalPasswordEmail(e) {
  const company = String((e && e.companyName) || 'HMC')
  const grower = String((e && e.growerName) || '')
  const code = String((e && e.accessCode) || '')
  const password = String((e && (e.password || e.pin)) || '')
  const x = hmcPortalEscapeHtml
  return {
    subject: `[HMC] New Grower Portal password — ${grower}`,
    bodyText: [
      company,
      '',
      'Your Grower Portal password was reset.',
      '',
      `Grower: ${grower}`,
      `Access code: ${code}`,
      `New password: ${password}`,
      '',
      'Open the Grower Portal link from the dairy (on the farm Wi-Fi) and sign in with your access code and this password.',
      'Do not share this password. If you did not ask for a reset, call the dairy office.',
    ].join('\n'),
    html: `<div style="font-family:system-ui,sans-serif;line-height:1.5">
  <p><strong>${x(company)}</strong></p>
  <p>Your Grower Portal password was reset for <strong>${x(grower)}</strong>.</p>
  <p>Access code: <code>${x(code)}</code></p>
  <p>New password: <strong style="font-size:20px;letter-spacing:0.05em">${x(password)}</strong></p>
  <p>Open the Grower Portal link from the dairy (on the farm Wi-Fi) and sign in with your access code and this password.</p>
  <p style="color:#666">If you did not ask for a reset, contact the dairy office.</p>
</div>`,
  }
}

/** mailto: draft from the grower to the dairy asking for a new password. */
function hmcPortalResetMail(e) {
  const to = String((e && e.companyEmail) || '').trim()
  const code = hmcPortalNormCode(e && e.accessCode)
  const subject = `[HMC Portal] Password reset request — access code ${code}`
  const body = [
    'Please reset my Grower Portal password.',
    '',
    `Dairy / operation: ${String((e && e.operationName) || '')}`,
    `Access code: ${code}`,
    `My email: ${String((e && e.growerEmail) || '').trim()}`,
    '',
    'Dairy office: check this is the email you have on file for this grower, then open Growers → Grower Portal → Email new password and publish the portal again.',
  ].join('\n')
  return `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
}

async function hmcPortalPost(origin, path, body, fetchImpl) {
  const f = fetchImpl || globalThis.fetch
  const res = await f(`${origin}${path}`, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  })
  let data = {}
  try {
    data = (await res.json()) || {}
  } catch {
    data = {}
  }
  return { status: res.status, data }
}

function hmcPortalLockMessage(data) {
  const minutes = Math.max(1, Math.ceil((Number(data && data.retryAfterSeconds) || 900) / 60))
  return `Too many wrong tries. Sign-in is paused for about ${minutes} minute${minutes === 1 ? '' : 's'}. Ask the dairy office if you forgot your password.`
}

/** Fetch and decrypt the signed-in grower's snapshot again (also used right after sign-in). */
async function hmcPortalRefresh(session, fetchImpl) {
  const r = await hmcPortalPost(session.origin, '/api/unlock', { code: session.code, proof: session.proof }, fetchImpl)
  if (r.status === 200 && r.data.ciphertext) {
    return { ok: true, snapshot: await hmcPortalDecrypt(session.key, r.data.iv, r.data.ciphertext) }
  }
  if (r.status === 429) return { ok: false, signedOut: true, message: hmcPortalLockMessage(r.data) }
  if (r.status === 401) {
    return {
      ok: false,
      signedOut: true,
      message: 'Access code or password is not right. After 5 wrong tries, sign-in pauses for 15 minutes. Ask the dairy office if you need a new password.',
    }
  }
  if (r.status === 404) return { ok: false, signedOut: true, message: 'The dairy has not published the Grower Portal yet.' }
  throw new Error(`Grower Portal answered HTTP ${r.status}`)
}

async function hmcPortalSignIn(opts) {
  const o = opts || {}
  const base = o.base || (globalThis.location && globalThis.location.href) || 'http://localhost/'
  const origin = new URL(o.feedUrl || '/api/feed', base).origin
  const code = hmcPortalNormCode(o.code)
  const password = String(o.password == null ? '' : o.password)
  if (!code) return { ok: false, message: 'Enter the access code from your dairy.' }
  if (!password) return { ok: false, message: 'Enter your portal password.' }
  const s = await hmcPortalPost(origin, '/api/salt', { code }, o.fetchImpl)
  if (s.status === 429) return { ok: false, message: hmcPortalLockMessage(s.data) }
  if (s.status !== 200 || !s.data.salt) {
    return { ok: false, message: 'The dairy computer did not answer the sign-in. Try again in a minute.' }
  }
  const key = await hmcPortalDeriveKey(code, password, s.data.salt, s.data.iterations)
  const session = { origin, code, key, proof: await hmcPortalProof(key) }
  const r = await hmcPortalRefresh(session, o.fetchImpl)
  if (!r.ok) return { ok: false, message: r.message }
  return { ok: true, session, snapshot: r.snapshot }
}

const SHARED_FUNCTIONS = [
  hmcPortalNormCode,
  hmcPortalHex,
  hmcPortalUnhex,
  hmcPortalRandomHex,
  hmcPortalRandomInt,
  hmcPortalUtf8,
  hmcPortalSha256K,
  hmcPortalSha256Init,
  hmcPortalSha256Compress,
  hmcPortalSha256Run,
  hmcPortalSha256Out,
  hmcPortalSha256,
  hmcPortalSha256Hex,
  hmcPortalHmacStates,
  hmcPortalHmac,
  hmcPortalPbkdf2,
  hmcPortalChacha20,
  hmcPortalPasswordProblem,
  hmcPortalGeneratePassword,
  hmcPortalGenerateAccessCode,
  hmcPortalDeriveKey,
  hmcPortalMakeRecord,
  hmcPortalKeyFor,
  hmcPortalLookup,
  hmcPortalProof,
  hmcPortalVerifier,
  hmcPortalSealParts,
  hmcPortalEncrypt,
  hmcPortalDecrypt,
  hmcPortalBuildFeed,
  hmcPortalUpgradeVault,
  hmcPortalEscapeHtml,
  hmcPortalPasswordEmail,
  hmcPortalResetMail,
  hmcPortalPost,
  hmcPortalLockMessage,
  hmcPortalRefresh,
  hmcPortalSignIn,
]

/** Names the shared chunk exports for main and grower bundles. */
const EXPORTED = [
  'hmcPortalNormCode',
  'hmcPortalPasswordProblem',
  'hmcPortalGeneratePassword',
  'hmcPortalKeyFor',
  'hmcPortalUpgradeVault',
  'hmcPortalMakeRecord',
  'hmcPortalSignIn',
  'hmcPortalRefresh',
  'hmcPortalResetMail',
]

module.exports = {
  SHARED_FUNCTIONS,
  EXPORTED,
  ...Object.fromEntries(SHARED_FUNCTIONS.map((fn) => [fn.name, fn])),
}
