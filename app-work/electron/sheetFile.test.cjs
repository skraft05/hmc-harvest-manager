/**
 * One reader for CSV, XLS, and XLSX. node --test app-work/electron/sheetFile.test.cjs
 */

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const XLSX = require('xlsx')
const { readSheetFile, csvRows, isSheetFileName, SHEET_ACCEPT, SHEET_DIALOG_FILTERS } = require('./sheetFile.cjs')

const ROWS = [['Ticket', 'Truck', 'Customer', 'Net'], ['5001', '03', 'Test "Home", North', '50000'], ['5002', '', 'Two\nlines', '48000']]

function bytesOf(bookType) {
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(ROWS), 'Scale')
  return XLSX.write(book, { type: 'buffer', bookType })
}

for (const bookType of ['csv', 'biff8', 'xlsx']) {
  test(`${bookType} gives the same rows, and a truck 03 keeps its zero`, () => {
    const buffer = bytesOf(bookType)
    assert.deepEqual(readSheetFile(XLSX, buffer)[0].rows, ROWS)
    assert.deepEqual(readSheetFile(XLSX, new Uint8Array(buffer).buffer)[0].rows, ROWS, 'an ArrayBuffer reads the same')
  })
}

test('CSV as other programs write it', () => {
  const plain = [['a', 'b'], ['1', '2']]
  for (const text of ['a,b\r\n1,2\r\n', '\ufeffa,b\n1,2', 'a;b\n1;2\n', 'a\tb\n1\t2\n', 'a,b\r1,2\r', '"a","b"\n"1","2"']) assert.deepEqual(csvRows(text), plain, JSON.stringify(text))
  assert.deepEqual(csvRows('a,b\n1,\n'), [['a', 'b'], ['1', '']])
  assert.deepEqual(csvRows('size\n5" pipe'), [['size'], ['5" pipe']], 'a quote inside a cell is text')
  const read = (buffer) => readSheetFile(XLSX, buffer)[0].rows
  assert.deepEqual(read(Buffer.from('\ufeffa,b\n1,2', 'utf16le')), plain)
  assert.deepEqual(read(Buffer.from('Se\xf1or,1', 'latin1')), [['Señor', '1']])
  assert.deepEqual(readSheetFile(XLSX, Buffer.alloc(0)), [])
})

test('the pickers offer all three', () => {
  for (const ext of ['csv', 'xls', 'xlsx']) {
    assert.ok(SHEET_ACCEPT.split(',').includes(`.${ext}`))
    assert.ok(SHEET_DIALOG_FILTERS[0].extensions.includes(ext))
    assert.ok(isSheetFileName(`Scale Download.${ext.toUpperCase()}`))
  }
  assert.ok(!isSheetFileName('scale.pdf'))
})
