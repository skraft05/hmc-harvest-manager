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

The first launch starts a 30-day demo. The days left sit in the sidebar under the version and the copyright line, with the computer code under that. When 30 days have passed, the app still opens and the working screens lock. Saved harvest data is left as it is. Setting the clock back does not add days.

The price is `PURCHASE_PRICE_USD` in `app-work/electron/demoLicense.cjs`. That is the only place it is set. The lock screen says: the demo has ended, purchase Simple Harvest for that amount to keep using it.

### Send a demo

Send either zip. Both start the same 30-day demo and take the same kind of purchase code.

- Mac: send the zip from the Mac build, `HMC-Harvest-Manager-<version>-mac.zip`. They unzip it and open the app. Do not codesign that build.
- Windows: from `app-work`, run `npm run desktop:pack`. Send `release-windows/HMC-Harvest-Manager-<version>-windows.zip`. They unzip it and open `HMC Harvest Manager.exe`.

`<version>` is the version already in `app-work/package.json`.

### Collect the payment

Use a Stripe Payment Link. Do not put a card form in the app, and do not take card numbers.

1. In the Stripe Dashboard, open Payment Links and create one.
2. Add a one-time product named Simple Harvest.
3. Set the price to `PURCHASE_PRICE_USD` (currently $4,000). If you change that constant, set the Payment Link to the same amount.
4. Send the buyer the Payment Link together with the Mac zip or the Windows zip.

After Stripe shows the payment:

1. The buyer reads the computer code in the sidebar (`Computer XXXX-XXXX-XXXX`) or on the lock screen (`This computer: XXXX-XXXX-XXXX`).
2. From `app-work`, run `node scripts/make-unlock-code.mjs XXXX-XXXX-XXXX`.
3. Send them the code it prints. They type it in. That computer stays unlocked. The code does not unlock a different computer.

The unlock is stored only in `demo-license.json` inside the existing `hmc-harvest-manager` saved-data folder. Copying the app or that folder to another computer does not take the trial or the unlock with it. Each computer needs its own purchase code.

### Move company data to a new computer

The license stays on the old computer. The company file does not contain it.

1. On the old computer, in the sidebar, choose **Export company data** and save the file.
2. Install Simple Harvest on the new computer and choose **Import company data**. Growers, contracts, loads, CASS, harvest day, season archives, and the saved company files come across.
3. The new computer opens locked. It does not start a new 30-day demo, and the old purchase code does not work there.
4. Read the new computer's code (`Computer XXXX-XXXX-XXXX` in the sidebar, or `This computer` on the lock screen).
5. From `app-work`, run `node scripts/make-unlock-code.mjs XXXX-XXXX-XXXX` and send that new code. The buyer types it in on the new computer.

## Names

The app is shown as **Simple Harvest**. Some internal names stay as they were so existing installs and
their saved data keep working: the GitHub repo (`hmc-harvest-manager`), the saved-data folder
(`hmc-harvest-manager`), the bundle id, the update feed, and the `.app` and folder names inside the
Mac update zip.
