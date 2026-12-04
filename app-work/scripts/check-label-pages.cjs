/**
 * Renders sample labels in real Electron (the same Chromium the app prints with) and checks that
 * each one is exactly one PDF page with nothing cut off. Run it with Electron, one case per run:
 *
 *   CASE=normal OUT=/tmp/labels node_modules/.bin/electron --no-sandbox scripts/check-label-pages.cjs
 *   (CASE=all runs every case in one window sequence; on some Linux setups Electron needs one
 *    process per case, so the test wrapper runs them one at a time.)
 *
 * It prints one JSON line starting with RESULT and writes <OUT>/<case>.pdf. Needs a display
 * (xvfb-run on a headless box). Not part of the default test run: see electron/labelFix.test.cjs.
 */
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const Track = require('../src/cass/simpleTrack.cjs')
const LabelPrint = require('../electron/labelPrint.cjs')
const Layout = require('../src/cass/labelLayout.cjs')
const { calibrationPage } = require('../src/cass/calibrationLabel.cjs')

const settings = process.env.SETTINGS ? JSON.parse(process.env.SETTINGS) : {}

const CASES = {
  withDateTime: { facilityName: 'Kraft Farms', sampleId: '33066', growerName: 'John Smith', commodity: 'High Moisture Corn', moisture: 18.4, testWeight: 56.2, temperature: 72, sampleDate: '12/4/2026', sampleTime: '9:30 AM' },
  normal: { facilityName: 'Kraft Farms', sampleId: '33066', growerName: 'John Smith', commodity: 'High Moisture Corn', moisture: 18.4, testWeight: 56.2, temperature: 72 },
  longest: Track.testLabelModel(settings, true),
  sparse: { facilityName: 'Kraft Farms', sampleId: '7', growerName: '', commodity: '', moisture: '—', testWeight: '—', temperature: '—' },
  onlyId: { facilityName: 'Kraft Family Dairies', sampleId: '123452', growerName: '', commodity: 'High Moisture Corn', moisture: 13.8, testWeight: 50.4, temperature: 64.1 },
  allFilledLongGrower: { facilityName: 'Kraft Family Dairies', sampleId: '20261204-0099', growerName: 'Wiggins Brothers Farming and Custom Harvesting Partnership', commodity: 'Small Grains Silage', moisture: 18.4, testWeight: 56.2, temperature: 72 },
  torture: { facilityName: 'A Very Long Company Name That Goes On And On Farms Dairies Custom Harvesting Incorporated', sampleId: 'TEST-20261204-0099-XYZ', growerName: 'X'.repeat(140), commodity: 'Small Grains Silage Mixed Blend With Other', moisture: 18.4, testWeight: 56.2, temperature: 72 },
}

app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const name = process.env.CASE || 'normal'
  const out = process.env.OUT || path.join(require('node:os').tmpdir(), 'hmc-label-pages')
  fs.mkdirSync(out, { recursive: true })
  const page = name === 'calibration' ? calibrationPage(settings) : Track.labelPage(CASES[name], settings, Layout.layoutFor(settings, process.env.TYPE || 'hmc'))
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } })
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page.html)}`)
  const media = LabelPrint.starMedia(page.widthIn, page.heightIn)
  const size = LabelPrint.mediaPageIn(media)
  const made = await LabelPrint.renderOneLabelPdf(win.webContents, size.widthIn, size.heightIn)
  if (made.pdf) fs.writeFileSync(path.join(out, `${name}.pdf`), made.pdf)
  // Where the QR code and the label box ended up, in inches, in the layout the PDF was made from.
  const geometry = await win.webContents.executeJavaScript(`(() => {
    const px = 96
    const label = document.querySelector('.st-label')
    const qr = document.querySelector('[data-field="qr"]')
    const svg = document.querySelector('.cal-svg')
    const rect = (n) => { const r = n.getBoundingClientRect(); return { left: r.left / px, top: r.top / px, right: r.right / px, bottom: r.bottom / px } }
    return {
      page: { widthIn: document.documentElement.clientWidth / px, heightIn: document.documentElement.clientHeight / px },
      label: label ? rect(label) : null,
      qr: qr ? rect(qr) : null,
      fields: [...document.querySelectorAll('[data-field]')].map((n) => n.getAttribute('data-field')),
      calibration: svg ? { lines: svg.querySelectorAll('line').length, texts: [...svg.querySelectorAll('text')].map((t) => t.textContent), rects: svg.querySelectorAll('rect').length, box: rect(svg) } : null,
    }
  })()`)
  console.log('RESULT ' + JSON.stringify({ name, ok: made.ok, media: media.media, pages: made.pages, layoutPages: made.layoutPages, boxes: made.boxes, fit: made.fit, geometry, message: made.message }))
  app.quit()
})
