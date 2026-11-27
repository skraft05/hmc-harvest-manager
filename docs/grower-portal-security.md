# Grower Portal security (LAN)

How the Grower Portal protects grower data today, and what it does not do.

## What growers see

- Each grower has an **access code** (random, like `K7QM-R2XD`) and a **password**
  the office sets: at least 8 characters, not a 4-digit PIN, not a common word or
  a straight run like `12345678`. "Suggest strong password" makes one like
  `k7qm-2xrd-9pfh`.
- Growers open the LAN link (`http://<office-computer>:8787/`) on the farm Wi-Fi,
  type the access code and password, and see only their own loads and contracts.
- Five wrong passwords for one access code (or ten from one phone across codes)
  pause sign-in for 15 minutes.

## What is stored

| Where | What |
| --- | --- |
| Office app (local storage) | A key record per grower: PBKDF2-SHA256 key (600,000 rounds, random 16-byte salt per grower) made from access code + password. The password itself is not kept. |
| `userData/grower-portal-feed.json` (owner-only file) | Per grower: SHA-256 of the access code, the salt, a verifier (hash of a hash of the key), and the grower's snapshot encrypted with AES-256-GCM. No names, access codes, contract names or emails. |
| Season archives | No portal passwords, PINs or key records. Archives made by earlier versions are cleaned on start-up. |

Old 4-digit PINs are not converted: those growers show "needs a new password" and
the office is told once after the update. Old plain-text passwords that already
meet the rules are converted to key records and the plain text is deleted.

## What the LAN server does

- Answers only private, loopback and link-local addresses, and only for LAN-style
  `Host` names (IP addresses, `localhost`, single-label names, `.local`, `.lan`,
  `.home`, `.internal`, `.home.arpa`), which blocks DNS-rebinding pages.
- Serves `grower.html` and the files it loads. Nothing else from the app (main app,
  contract templates, tutorial video) is reachable.
- `GET /api/feed` returns only the operation name, contact email and publish time.
- `POST /api/salt` returns the salt for an access code. Unknown codes get a stable
  decoy salt, so codes cannot be probed.
- `POST /api/unlock` checks a proof made from the key and returns that one grower's
  ciphertext. Wrong proofs are counted and locked out as above.
- JSON bodies only, 2 KB limit, request timeouts, 120 requests per minute per
  address, no CORS, strict CSP (scripts and connections to itself only, no
  forms, no framing), `X-Frame-Options: DENY`, `nosniff`, `no-referrer`, `no-store`.

## Plain HTTP, and why not HTTPS

The LAN link is plain HTTP. The password is never sent and the grower's data
travels encrypted (it is decrypted on the phone), so someone only watching the
farm Wi-Fi sees ciphertext and a one-way proof. They could replay that proof to
fetch the same ciphertext, but not read it. Someone who can actively tamper with
traffic on the network (for example a rogue access point) could change the page
in transit and capture the password as it is typed. HTTPS is what stops that.

HTTPS is not added because there is no simple, reliable way to do it on a farm
network: a self-signed certificate shows a full-page warning on every phone (and
teaches people to click through warnings), and a trusted certificate needs a
public domain name pointing at the office computer. The hosted portal (plan in
progress) will be HTTPS.

Keep the farm Wi-Fi password-protected (WPA2/WPA3) and off public or guest
networks.

## Internet publishing

Publishing to filebin.net is switched off: anything uploaded there could be read by
anyone with the link. Growers use the LAN link until the hosted portal is ready.
