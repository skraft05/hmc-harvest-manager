/**
 * Drives the real label preview and arranger in real Electron (the Chromium the app runs in), with
 * the app's own Content-Security-Policy, and checks what the screen does:
 *
 *   SHOTS=/some/folder xvfb-run node_modules/.bin/electron --no-sandbox scripts/check-label-preview.cjs
 *
 * It loads dist/assets/cass.js into a bare page that carries the CSP from dist/index.html, with a
 * stand-in for the desktop printer, then: opens the preview in confirm mode, checks the fit
 * indicator, moves a field with the arrow button and by drag and drop, hides a field, prints
 * (one page sent), opens a label that cannot fit (Print blocked, Cancel sends nothing), and checks
 * automatic mode prints without opening anything. It writes PNG screenshots to SHOTS and prints one
 * line `RESULT {json}`; the exit code is 1 when a check failed.
 */
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const dist = path.join(__dirname, '..', 'dist')
const shots = process.env.SHOTS || path.join(os.tmpdir(), 'hmc-label-preview')
fs.mkdirSync(shots, { recursive: true })

const indexHtml = fs.readFileSync(path.join(dist, 'index.html'), 'utf8')
const csp = indexHtml.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)[1]
const page = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>label preview check</title>
<link rel="stylesheet" href="${path.join(dist, 'assets', 'cass.css')}"></head>
<body style="margin:0;background:#f4f1ea;font-family:Arial"><div style="padding:24px"><h1>Harvest Day</h1><p>The app behind the preview.</p></div>
<script>window.hmcDesktop={printHtmlSilent:async(p)=>{(window.__prints=window.__prints||[]).push(p);return{ok:true,message:'Printed 1 label (1 page sent)',pdfPages:1}}};</script>
<script src="${path.join(dist, 'assets', 'cass.js')}"></script></body></html>`

const checks = []
const check = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail: ok ? undefined : detail })

app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const pageFile = path.join(os.tmpdir(), `hmc-label-preview-${process.pid}.html`)
  fs.writeFileSync(pageFile, page)
  const win = new BrowserWindow({ width: 1280, height: 860, show: false, webPreferences: { offscreen: true, sandbox: true } })
  const errors = []
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) errors.push(message)
  })
  await win.loadFile(pageFile)
  const js = (code) => win.webContents.executeJavaScript(code, true)
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const until = async (code, label) => {
    for (let i = 0; i < 100; i += 1) {
      if (await js(code)) return true
      await wait(50)
    }
    check(`waited for ${label}`, false, 'timed out')
    return false
  }
  const shot = async (name) => {
    await wait(150)
    const image = await win.webContents.capturePage()
    fs.writeFileSync(path.join(shots, `${name}.png`), image.toPNG())
  }
  const order = () => js(`(() => { const f = document.querySelector('[data-label-frame]'); return [...f.contentDocument.querySelectorAll('[data-field]')].map((n) => n.getAttribute('data-field')) })()`)
  const listOrder = () => js(`[...document.querySelectorAll('[data-field-key]')].map((n) => n.getAttribute('data-field-key'))`)
  const status = () => js(`(() => { const s = document.querySelector('[data-label-fit]'); return s ? { state: s.getAttribute('data-label-fit'), text: s.textContent } : null })()`)

  const model = { facilityName: 'Kraft Farms', sampleId: '33066', growerName: 'John Smith', commodity: 'High Moisture Corn', moisture: 18.4, testWeight: 56.2, temperature: 72, sampleDate: '12/4/2026', sampleTime: '9:30 AM' }
  const base = { printerName: 'Star', facilityName: 'Kraft Farms', labelWidthIn: 3.15, labelHeightIn: 2, labelSafeMarginIn: 0.2, printModes: { hmc: 'confirm', dryCorn: 'automatic', track: 'confirm', box: 'confirm' } }
  js(`window.__settings = ${JSON.stringify(base)}; window.__model = ${JSON.stringify(model)}; window.__prints = []; window.__saved = []; 0`)

  // 1. Confirm mode: the preview opens, nothing is sent yet, and the label fits.
  await js(`window.__p = HmcCass.labelFlow.print({ type: 'hmc', model: window.__model, settings: window.__settings, title: 'Sample label - 33066', doneText: ' for Sample ID 33066' }); 0`)
  await until(`!!document.querySelector('[data-label-preview]') && document.querySelector('[data-label-fit]').getAttribute('data-label-fit') !== 'checking'`, 'the preview fit check')
  let s = await status()
  check('preview opens and says it fits', s && s.state === 'fits' && /Fits on one label/.test(s.text), s)
  check('nothing is sent before Print', (await js('window.__prints.length')) === 0)
  check('Print is enabled when it fits', (await js(`!document.querySelector('[data-label-print]').disabled`)) === true)
  check('default field order', (await listOrder()).slice(0, 7).join() === 'company,sampleId,grower,commodity,moisture,testWeight,temp', await listOrder())
  check('label shows the QR code', (await order()).includes('qr'))
  await shot('preview')

  // 2. The up button moves Grower above Sample ID, in the list and on the label.
  await js(`document.querySelector('[data-field-up="grower"]').click(); 0`)
  await until(`document.querySelector('[data-label-fit]').getAttribute('data-label-fit') !== 'checking'`, 'refit after move')
  let o = await order()
  check('up button moves the field on the label', o.indexOf('grower') < o.indexOf('sampleId'), o)

  // 3. Drag and drop: Temp dropped on Commodity.
  await js(`(() => {
    const from = document.querySelector('[data-field-key="temp"]'); const to = document.querySelector('[data-field-key="commodity"]');
    const dt = new DataTransfer();
    from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    from.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
  })(); 0`)
  await until(`document.querySelector('[data-label-fit]').getAttribute('data-label-fit') !== 'checking'`, 'refit after drag')
  o = await order()
  check('drag and drop moves the field', o.indexOf('temp') < o.indexOf('commodity'), o)

  // 4. Hide Moisture; show Date.
  await js(`document.querySelector('[data-field-show="moisture"]').click(); 0`)
  await until(`document.querySelector('[data-label-fit]').getAttribute('data-label-fit') !== 'checking'`, 'refit after hide')
  await js(`document.querySelector('[data-field-show="date"]').click(); 0`)
  await until(`document.querySelector('[data-label-fit]').getAttribute('data-label-fit') !== 'checking'`, 'refit after show')
  o = await order()
  check('a hidden field leaves the label', !o.includes('moisture'), o)
  check('a shown field joins the label', o.includes('date'), o)
  await shot('arranger')

  // 4b. Position: the bottom margin and the shift change the preview and what is sent.
  const pos = (key) => js(`document.querySelector('[data-place-value="${key}"]').textContent`)
  check('position starts at the defaults', (await pos('labelBottomMarginIn')) === '0.30 in' && (await pos('labelSafeMarginIn')) === '0.20 in' && (await pos('labelOffsetYIn')) === '0.00 in', await pos('labelBottomMarginIn'))
  const guideBefore = await js(`document.querySelector('.hmc-lp-guide').style.height`)
  await js(`document.querySelector('[data-place-plus="labelBottomMarginIn"]').click(); 0`)
  await until(`document.querySelector('[data-label-fit]').getAttribute('data-label-fit') !== 'checking'`, 'refit after margin')
  await js(`document.querySelector('[data-place-minus="labelOffsetYIn"]').click(); 0`)
  await until(`document.querySelector('[data-label-fit]').getAttribute('data-label-fit') !== 'checking'`, 'refit after shift')
  check('the margin and shift steppers show the new numbers', (await pos('labelBottomMarginIn')) === '0.35 in' && (await pos('labelOffsetYIn')) === '-0.05 in', [await pos('labelBottomMarginIn'), await pos('labelOffsetYIn')])
  check('the dashed guide moves with the bottom margin', parseFloat(await js(`document.querySelector('.hmc-lp-guide').style.height`)) < parseFloat(guideBefore), guideBefore)
  const vars = await js(`(() => { const d = document.querySelector('[data-label-frame]').contentDocument; return d.documentElement.outerHTML.match(/--st-safe-b: [^;]+; --st-off-x: [^;]+; --st-off-y: [^;]+;/)[0] })()`)
  check('the preview page carries the margin and shift', vars === '--st-safe-b: 0.35in; --st-off-x: 0in; --st-off-y: -0.05in;', vars)
  const qrGap = await js(`(() => { const d = document.querySelector('[data-label-frame]').contentDocument; const l = d.querySelector('.st-label').getBoundingClientRect(); const q = d.querySelector('[data-field="qr"]').getBoundingClientRect(); return (l.bottom - q.bottom) / 96 })()`)
  check('the QR code sits 0.40 in above the page bottom in the preview', Math.abs(qrGap - 0.4) < 0.02, qrGap)
  await shot('position')

  // 5. Print: exactly one page is sent, with the arrangement, and the arrangement is handed back to be saved.
  const arranged = await order()
  await js(`document.querySelector('[data-label-print]').click(); 0`)
  const result = await js(`window.__p.then((r) => r)`)
  check('Print sends one label', result.ok === true && (await js('window.__prints.length')) === 1, result)
  const sent = await js('window.__prints[0]')
  check('the print carries the position, and the sent page is the previewed page', /--st-safe-b: 0\.35in; --st-off-x: 0in; --st-off-y: -0\.05in;/.test(sent.html), sent.html.slice(0, 0))
  check('what printed is what was previewed', sent && sent.pageWidthIn === 3.15 && sent.pageHeightIn === 2 && arranged.every((key) => key === 'qr' || sent.html.includes(`data-field="${key}"`)), sent && { w: sent.pageWidthIn })
  const sentOrder = sent.html.match(/data-field="(\w+)"/g).map((m) => m.slice(12, -1))
  check('the sent label has the previewed order', JSON.stringify(sentOrder) === JSON.stringify(arranged), { sentOrder, arranged })
  check('the preview is closed after Print', (await js(`!document.querySelector('[data-label-preview]')`)) === true)

  // 6. A label that cannot fit: Print is blocked and Cancel sends nothing.
  const tooBig = { ...model, facilityName: 'Hartman Brothers Family Farms and Custom Harvesting LLC', sampleId: 'TEST-20261204-0099', growerName: 'Hartman Brothers Family Farms and Custom Harvesting of Weld County and Surrounding Areas', sampleDate: '12/4/2026', sampleTime: '9:30 AM' }
  js(`window.__settings = ${JSON.stringify({ ...base, labelHeightIn: 1.2, labelSafeMarginIn: 0.3 })}; window.__model = ${JSON.stringify(tooBig)}; 0`)
  await js(`window.__layoutAll = { order: ['company','sampleId','grower','commodity','moisture','testWeight','temp','date','time'], hidden: [] }; window.__settings.labelLayouts = { hmc: window.__layoutAll }; window.__p = HmcCass.labelFlow.print({ type: 'hmc', model: window.__model, settings: window.__settings, title: 'Sample label - long', doneText: '' }); 0`)
  await until(`!!document.querySelector('[data-label-preview]') && document.querySelector('[data-label-fit]').getAttribute('data-label-fit') !== 'checking'`, 'the too-big preview')
  s = await status()
  check('a label that is too big says Does not fit', s && s.state === 'no' && /^Does not fit: \d+ fields? cut off/.test(s.text), s)
  check('Print is blocked while it does not fit', (await js(`document.querySelector('[data-label-print]').disabled`)) === true)
  await js(`document.querySelector('[data-label-print]').click(); 0`)
  check('clicking the blocked Print does nothing', (await js(`!!document.querySelector('[data-label-preview]')`)) === true && (await js('window.__prints.length')) === 1)
  await shot('does-not-fit')
  // Hiding fields makes it fit again.
  for (const key of ['date', 'time', 'testWeight', 'temp', 'commodity', 'moisture']) {
    await js(`document.querySelector('[data-field-show="${key}"]').click(); 0`)
    await until(`document.querySelector('[data-label-fit]').getAttribute('data-label-fit') !== 'checking'`, 'refit')
    s = await status()
    if (s.state === 'fits') break
  }
  check('hiding fields makes it fit again and Print opens up', s.state === 'fits' && (await js(`!document.querySelector('[data-label-print]').disabled`)) === true, s)
  // 7. A second request while the preview is open is refused, not stacked.
  const busy = await js(`HmcCass.labelFlow.print({ type: 'hmc', model: window.__model, settings: window.__settings }).then((r) => r)`)
  check('a second preview is not stacked', busy.busy === true && busy.ok === false, busy)
  await js(`document.querySelector('[data-label-cancel]').click(); 0`)
  const cancelled = await js(`window.__p.then((r) => r)`)
  check('Cancel sends nothing', cancelled.cancelled === true && cancelled.ok === false && (await js('window.__prints.length')) === 1, cancelled)

  // 8. Escape cancels.
  await js(`window.__p = HmcCass.labelFlow.print({ type: 'track', model: window.__model, settings: ${JSON.stringify(base)} }); 0`)
  await until(`!!document.querySelector('[data-label-preview]')`, 'the preview to open')
  await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 0`)
  const esc = await js(`window.__p.then((r) => r)`)
  check('Escape cancels', esc.cancelled === true && (await js('window.__prints.length')) === 1, esc)

  // 9. Automatic mode: no preview, one page sent straight away.
  const auto = await js(`HmcCass.labelFlow.print({ type: 'dryCorn', model: window.__model, settings: ${JSON.stringify(base)}, doneText: '' }).then((r) => r)`)
  check('automatic mode prints without opening the preview', auto.ok === true && (await js('window.__prints.length')) === 2 && (await js(`!document.querySelector('[data-label-preview]')`)) === true, auto)

  // 10. Box label preview and arrange mode with the longest sample names.
  await js(`window.__a = HmcCass.labelFlow.arrange('hmc'); 0`)
  await until(`!!document.querySelector('[data-label-preview]') && document.querySelector('[data-label-fit]').getAttribute('data-label-fit') !== 'checking'`, 'arrange preview')
  check('arrange mode has no Print button', (await js(`!document.querySelector('[data-label-print]')`)) === true)
  await js(`document.querySelector('[data-label-content="longest"]').click(); 0`)
  await until(`document.querySelector('[data-label-fit]').getAttribute('data-label-fit') !== 'checking'`, 'longest names')
  s = await status()
  check('arrange mode checks the longest names', s && (s.state === 'fits' || s.state === 'no'), s)
  await shot('arrange-longest')
  await js(`document.querySelector('[data-label-cancel]').click(); 0`)
  await js(`window.__a.then((r) => r)`)

  // 11. A commodity with its own setup: the preview names it and starts from its numbers and fields.
  const perCommodity = { ...base, printModes: { hmc: 'confirm' }, labelCommoditySetups: { 'Corn Silage': { labelBottomMarginIn: 0.5, layout: { order: ['company', 'sampleId', 'grower', 'commodity', 'moisture', 'testWeight', 'temp', 'date', 'time'], hidden: ['temp'] } } } }
  await js(`window.__p = HmcCass.labelFlow.print({ type: 'hmc', model: ${JSON.stringify({ ...model, commodity: 'Corn Silage' })}, settings: ${JSON.stringify(perCommodity)}, doneText: '' }); 0`)
  await until(`!!document.querySelector('[data-label-preview]') && document.querySelector('[data-label-fit]').getAttribute('data-label-fit') !== 'checking'`, 'the commodity preview')
  const named = await js(`document.querySelector('[data-label-commodity]').textContent`)
  check('the preview names the commodity and says changes stay with it', /Commodity: Corn Silage\. This commodity has its own label setup\..*Corn Silage labels only/.test(named), named)
  check('the preview starts from the commodity margins', (await pos('labelBottomMarginIn')) === '0.50 in', await pos('labelBottomMarginIn'))
  o = await order()
  check('the preview uses the commodity fields', o.includes('date') && o.includes('time') && !o.includes('temp'), o)
  await shot('commodity-preview')
  await js(`document.querySelector('[data-label-print]').click(); 0`)
  const silage = await js(`window.__p.then((r) => r)`)
  const silageSent = await js('window.__prints[window.__prints.length - 1].html')
  check('the commodity label is sent with its setup', silage.ok === true && /--st-safe-b: 0\.5in;/.test(silageSent) && silageSent.includes('data-field="date"'), silage)

  check('no script or style errors under the app CSP', errors.filter((text) => /Content Security Policy|Refused to/i.test(text)).length === 0, errors.slice(0, 3))

  const failed = checks.filter((item) => !item.ok)
  console.log(`RESULT ${JSON.stringify({ ok: failed.length === 0, checks: checks.length, failed, shots })}`)
  fs.rmSync(pageFile, { force: true })
  app.exit(failed.length ? 1 : 0)
})
