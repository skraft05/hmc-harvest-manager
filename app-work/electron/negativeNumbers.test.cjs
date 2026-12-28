/**
 * node --test app-work/electron/negativeNumbers.test.cjs
 *
 * Number boxes that take negatives keep the minus sign while it is typed, one
 * key at a time, in a real React page. All prices here are made up.
 */
'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { JSDOM } = require('jsdom')
const ts = require('typescript')

const { window } = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true })
Object.assign(globalThis, { window, document: window.document, MutationObserver: window.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true })
const React = require('react')
const { createRoot } = require('react-dom/client')

const S = require('../src/cass/signedNumber.cjs')

const dist = path.join(__dirname, '../dist')
const main = fs.readFileSync(path.join(dist, 'assets', fs.readFileSync(path.join(dist, 'index.html'), 'utf8').match(/assets\/(main-[\w-]+\.js)/)[1]), 'utf8')

/** The component from its source file, on the real React. */
const SignedNumber = (() => {
  const source = fs.readFileSync(path.join(__dirname, '../src/cass/signedNumber.jsx'), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: 'h' } })
  const mod = { exports: {} }
  const from = { './react.js': { h: React.createElement, R: React }, './signedNumber.cjs': S }
  new Function('require', 'exports', outputText)((name) => from[name], mod.exports)
  return mod.exports.SignedNumber
})()

/** The box as it was: redrawn from the saved number at every key. */
const OldBox = ({ value, onNumber }) => React.createElement('input', { type: 'number', value: value || '', onChange: (e) => onNumber(Number(e.target.value) || 0) })

/** Puts a box on a page and types into it. `text` is what a person sees, including a "-" the box itself reports as empty. */
function page(Box, start, props = {}) {
  const root = createRoot(window.document.getElementById('root').appendChild(window.document.createElement('div')))
  const box = { saved: start, text: '' }
  function Screen() {
    const [value, setValue] = React.useState(start)
    box.saved = value
    box.set = setValue
    return React.createElement(Box, { ...props, value, onNumber: setValue })
  }
  React.act(() => root.render(React.createElement(Screen)))
  const input = [...window.document.querySelectorAll('input')].pop()
  const setNative = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
  box.text = input.value
  box.input = input
  box.type = (keys, { replace = true } = {}) => {
    if (replace) box.text = ''
    for (const key of keys) {
      const typed = box.text + key
      React.act(() => {
        setNative.call(input, typed)
        box.reported = input.value
        input.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
      box.text = input.value === box.reported ? typed : input.value
    }
    return box
  }
  box.leave = () => {
    React.act(() => input.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true })))
    box.text = input.value
    return box
  }
  return box
}

const CASES = [
  ['-0.15', -0.15],
  ['-0.2', -0.2],
  ['-.15', -0.15],
  ['-0.05', -0.05],
  ['-1.05', -1.05],
  ['0', 0],
  ['0.15', 0.15],
  ['0.05', 0.05],
  ['.35', 0.35],
  ['12', 12],
]

test('typing into an empty basis box keeps every character and saves that number', () => {
  for (const [keys, saved] of CASES) {
    const box = page(SignedNumber, 0).type(keys)
    assert.equal(box.text, keys, `${keys} stays as typed`)
    assert.equal(box.saved, saved, `${keys} is saved`)
    assert.ok(!Object.is(box.saved, -0), `${keys} is never saved as -0`)
  }
})

test('the old box fails the same typing, so these tests catch the bug', () => {
  assert.equal(page(OldBox, 0).type('-0.15').saved, 0.15)
  assert.equal(page(OldBox, 0).type('-0.2').saved, 0.2)
  assert.equal(page(OldBox, 0).type('-.15').saved, -0.15)
})

test('typing over a saved number works the same, with 0 shown or blank', () => {
  for (const [start, zero] of [[0.25, ''], [-0.15, 0], [0, 0]]) {
    for (const [keys, saved] of CASES) {
      const box = page(SignedNumber, start, { zero }).type(keys)
      assert.deepEqual([box.text, box.saved], [keys, saved], `${keys} over ${start}`)
    }
  }
})

test('leaving the box shows the saved number, and a change from elsewhere shows at once', () => {
  assert.equal(page(SignedNumber, 0).type('-0.150').leave().text, '-0.15')
  assert.equal(page(SignedNumber, 0).type('-0').leave().text, '')
  assert.equal(page(SignedNumber, -0.05, { zero: 0 }).type('-0').leave().text, '0')
  const box = page(SignedNumber, 0).type('-0.15')
  React.act(() => box.set(0.3))
  assert.equal(box.input.value, '0.3')
})

test('a missing saved number is blank, or 0 where the box shows 0', () => {
  for (const empty of [undefined, null, '', 0, -0]) {
    assert.equal(S.shownText(null, empty), '')
    assert.equal(S.shownText(null, empty, 0), 0)
  }
})

test('the shipped basis, moisture dock and hours adjust boxes use it', () => {
  assert.ok(main.includes('children:`Basis $/bu`}),(0,X.jsx)(window.HmcCass.SignedNumber,{step:`0.001`,value:e.basis,'))
  assert.ok(main.includes('(window.HmcCass.SignedNumber,{step:`0.01`,value:e.payoutPerBu,zero:0,'))
  assert.ok(main.includes('(window.HmcCass.SignedNumber,{step:`0.5`,value:e.hoursAdjust,'))
  assert.ok(!main.includes('value:e.basis||``') && !main.includes('value:e.hoursAdjust||``'))
  assert.match(fs.readFileSync(path.join(dist, 'assets/cass.js'), 'utf8'), /SignedNumber:\w+/)
})

test('the label filled in for a typed dock puts the minus sign before the dollar sign', () => {
  const label = new Function(`${main.match(/function ms\(e\)\{return e===0\?.*?\}`\}/)[0]};return ms`)()
  assert.deepEqual([-0.2, 0, 0.05].map(label), ['-$0.20', '$0.00', '+$0.05'])
})

test('a typed basis of -0.15 on a $4.40 board price pays $4.25 a bushel', async () => {
  const chunk = main.match(/from"\.\/(jsx-runtime-[\w-]+\.js)"/)[1]
  const mod = await import(pathToFileURL(path.join(dist, 'assets', chunk)).href)
  const calc = main.match(/(\w+)\(\{testedBushelWeight:n\.testedBushelWeight/)[1]
  const from = main.match(/import\{([^}]*)\}from"\.\/jsx-runtime/)[1].split(',').map((pair) => pair.trim().split(' as ')).find(([, as]) => as === calc)[0]
  const price = (keys) =>
    mod[from]({
      testedMoisture: 15.5,
      testedBushelWeight: 56,
      foreignMaterial: 1,
      deliveredTons: 20,
      correctionSlope: 0,
      tranches: [{ id: 't1', option: 'opt2_dec_2026', cmePrice: 4.4, basis: page(SignedNumber, 0).type(keys).saved, percentOfTons: 1 }],
    }).blendedPricePerBu.toFixed(2)
  assert.deepEqual(['-0.15', '-.15', '-0.2', '0', '0.15'].map(price), ['4.25', '4.25', '4.20', '4.40', '4.55'])
})
