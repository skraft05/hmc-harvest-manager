# Simple Harvest

Full desktop app. Current Mac release line: **1.20.36**.

## Help → Updates

GitHub Releases: `https://api.github.com/repos/skraft05/hmc-harvest-manager/releases`

Filebin feeds (`hmc-kfd-updates`, `hmc-kraft-kfd`) are retired.

## Mac build

`release-1.20.36/HMC-Harvest-Manager-1.20.36-mac.zip`

```bash
./scripts/install-mac.sh
./scripts/publish-github-release.sh
```

## Demo and purchase

The first launch starts a 30-day demo. The days left, the computer code, the version, and the copyright line sit together at the bottom of each page. When 30 days have passed, the app still opens and the working screens lock. Saved harvest data is left as it is. Setting the clock back does not add days.

Prices live in `app-work/electron/demoLicense.cjs`. `PURCHASE_PRICE_USD` is the one-time price. `MONTHLY_PRICE_USD` and `MONTHLY_MONTHS` are the monthly plan. `RENEWAL_PRICE_USD` is the yearly update payment. The lock screen shows both ways to buy. During the demo, the same choice sits in that bottom line, after the computer code.

`ONE_TIME_PAYMENT_URL`, `MONTHLY_PAYMENT_URL`, and `RENEWAL_PAYMENT_URL` in that same file hold the live public payment links. Each price is a button on the lock screen and on that bottom line, and the button opens its link in the browser. An empty constant would stay ordinary text and would not open anything. Do not put a secret key in those constants.

### Send a demo

Send either zip. Both start the same 30-day demo and take the same kind of purchase code.

- Mac: send the zip from the Mac build, `HMC-Harvest-Manager-<version>-mac.zip`. They unzip it and open `Simple Harvest.app`. Do not codesign that build.
- Windows: from `app-work`, run `npm run desktop:pack`. Send `release-windows/HMC-Harvest-Manager-<version>-windows.zip`. They unzip it and open `HMC Harvest Manager.exe`. That file name stays, so an already-installed Windows copy can still find the update. The window title is Simple Harvest.

`<version>` is the version already in `app-work/package.json`.

### Collect the payment

Use Stripe Payment Links. Do not put a card form in the app, and do not take or store card numbers. The app does not contact Stripe. When Stripe reports a successful payment, the webhook emails that customer an unlock code for their computer. A declined or failed payment does not email a code. The computer locks when the paid period is not covered, and it stays locked until a later success emails a new code. The manual commands below still make the same codes. Stratton's owner unlock is unchanged: the webhook never emails an owner code.

Create three links. If a constant changes, change the matching link to the same amount.

1. One-time: a one-time product named Simple Harvest, priced at `PURCHASE_PRICE_USD` (currently $4,000). This is the up-front purchase, or the purchase after the 30-day demo.
2. Monthly: a subscription of `MONTHLY_PRICE_USD` a month (currently $500) that ends after `MONTHLY_MONTHS` payments (12 months, $6,000). Stripe bills it automatically.
3. Renewal: a subscription of `RENEWAL_PRICE_USD` a year (currently $1,000) for maintenance and updates.

Send the buyer the one-time link or the monthly link, together with the Mac zip or the Windows zip. Send the renewal link when the anniversary comes due. The same three links are already in the constants above, so the buttons in the app open them. The unlock code is still required after payment. The link does not unlock the computer by itself.

The buyer reads the computer code in the sidebar (`Computer XXXX-XXXX-XXXX`) or on the lock screen (`This computer: XXXX-XXXX-XXXX`). From `app-work`:

- One-time $4,000: `node scripts/make-unlock-code.mjs XXXX-XXXX-XXXX`. That computer unlocks. One year later the $1,000 update payment is due. If it is not paid, the working screens lock until you run `node scripts/make-renewal-code.mjs XXXX-XXXX-XXXX 1` (then `2` the next year) and they type that code in.
- Monthly $500: after each paid month, `node scripts/make-monthly-code.mjs XXXX-XXXX-XXXX N`, where N is how many months are paid. The computer stays unlocked only while those payments cover today. A missed month locks the working screens until a new code brings them current. After 12 paid months the plan is paid in full. The $1,000 anniversary is then due each year, the same renewal command as above.
- Stratton's own computer: `node scripts/make-unlock-code.mjs --owner XXXX-XXXX-XXXX`. That copy is not on a payment plan. An unlock saved before these plans is left that way too.

The code works on that computer only. The unlock is stored only in `demo-license.json` inside the existing `hmc-harvest-manager` saved-data folder. Copying the app or that folder does not take the trial, the unlock, or the payment plan.

### Turn the webhook on

From `app-work`, on a machine you control: `node scripts/stripe-webhook.mjs`. It listens on `127.0.0.1:8787` at `/stripe/webhook`. Point a public https address at that path. The app does not contain a Stripe secret. Put these in the environment on that machine, and do not commit them or paste them into a chat:

- `STRIPE_WEBHOOK_SECRET` — the signing secret shown when you create the endpoint
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` — where the unlock email is sent from
- `STRIPE_LICENSE_FILE` — optional path for the payment record. The default is `~/.simple-harvest/stripe-licenses.json`

In the Stripe Dashboard:

1. On the one-time Payment Link, set metadata `plan` to `onetime`. On the monthly link, set `plan` to `monthly`. On the yearly link, set `plan` to `renewal`.
2. On each of those three links, add a required custom field labeled `Computer code`. The buyer types the code from the sidebar (`XXXX-XXXX-XXXX`). A link opened with `?client_reference_id=` that same code works too.
3. Developers → Webhooks → Add endpoint. URL: `https://<your host>/stripe/webhook`.
4. Select these events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `invoice.paid`, `invoice.payment_failed`.

A paid event emails the code for that computer. A failed or declined event records the computer as locked and does not email a code. The next successful payment emails the code that opens it again.

### Customer contracts

The Word contracts shipped with the app are starting templates. The buyer name, contact, phone, and address on them come from Company & access, and a blank setting prints as a blank line. A customer does not start with those as a live contract. On each commodity they import their own file. If that file sets a price, dry matter, payment schedule, or moisture, the app uses those values. If it leaves one out, the starting setup stays the default. The template files stay in the app. High moisture corn labels stay as they are.

### Move company data to a new computer

The license stays on the old computer. The company file does not contain it.

1. On the old computer, in the sidebar, choose **Export company data** and save the file.
2. Install Simple Harvest on the new computer and choose **Import company data**. Growers, contracts, loads, CASS, harvest day, season archives, and the saved company files come across.
3. The new computer opens locked. It does not start a new 30-day demo, and the old purchase code does not work there.
4. Read the new computer's code (`Computer XXXX-XXXX-XXXX` in the sidebar, or `This computer` on the lock screen).
5. From `app-work`, make a new code for that computer's id (one-time, monthly, or `--owner`) and send it. The old code does not work there. The buyer types the new one in.

## Names

The app is shown as **Simple Harvest**. Some internal names stay as they were so existing installs and
their saved data keep working: the GitHub repo (`hmc-harvest-manager`), the saved-data folder
(`hmc-harvest-manager`), the bundle id, the update feed, and the `.app` and folder names inside the
Mac update zip.
