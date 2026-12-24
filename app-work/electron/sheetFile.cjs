/**
 * Reads a CSV, XLS (the old binary Excel format), or XLSX file into rows, the
 * same way for each: `[{ name, rows }]`, one entry per sheet, each row an array
 * of cells with '' for a blank. Used in the main window and on the desktop side.
 *
 * Pass the SheetJS copy the caller already has. CSV does not go through it:
 * SheetJS turns a truck "03" into 3 and guesses at dates, and an XLS or XLSX
 * file keeps "03". A CSV cell therefore always stays the text in the file.
 */

'use strict'

const SHEET_EXTENSIONS = ['csv', 'xls', 'xlsx']

/** For `<input type="file" accept>`. */
const SHEET_ACCEPT = [
  ...SHEET_EXTENSIONS.map((ext) => `.${ext}`),
  'text/csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
].join(',')

/** For Electron's `dialog.showOpenDialog({ filters })`. Linux dialogs match case, so both are listed. */
const SHEET_DIALOG_FILTERS = [
  { name: 'CSV or Excel', extensions: [...SHEET_EXTENSIONS, ...SHEET_EXTENSIONS.map((ext) => ext.toUpperCase())] },
]

function isSheetFileName(name) {
  return SHEET_EXTENSIONS.includes(String(name || '').split('.').pop().toLowerCase())
}

function asBytes(data) {
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
}

const startsWith = (bytes, ...lead) => lead.every((value, index) => bytes[index] === value)

/** By content, not by name: scale software often saves plain text with an .xls name. */
function isWorkbook(bytes) {
  if (startsWith(bytes, 0x50, 0x4b) || startsWith(bytes, 0xd0, 0xcf, 0x11, 0xe0)) return true
  if (bytes[0] === 0x09 && bytes[1] <= 0x08 && bytes[3] === 0x00 && bytes[2] <= 0x10) return true
  return /^\s*</.test(decodeText(bytes.subarray(0, 200)))
}

function decodeText(bytes) {
  if (startsWith(bytes, 0xff, 0xfe)) return new TextDecoder('utf-16le').decode(bytes)
  if (startsWith(bytes, 0xfe, 0xff)) return new TextDecoder('utf-16be').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

/** The separator the first lines use most, outside quotes. */
function delimiterOf(text) {
  const sample = text.slice(0, 5000).replace(/"[^"]*"/g, '')
  const count = (mark) => sample.split(mark).length
  return ['\t', ';'].reduce((best, mark) => (count(mark) > count(best) ? mark : best), ',')
}

function csvRows(source) {
  const text = source.replace(/^\ufeff/, '')
  const mark = delimiterOf(text)
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  const endCell = () => {
    row.push(cell)
    cell = ''
  }
  const endRow = () => {
    endCell()
    rows.push(row)
    row = []
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (char !== '"') cell += char
      else if (text[i + 1] === '"') {
        cell += '"'
        i += 1
      } else quoted = false
    } else if (char === '"' && cell.trim() === '') {
      cell = ''
      quoted = true
    } else if (char === mark) endCell()
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1
      endRow()
    } else cell += char
  }
  if (cell !== '' || row.length) endRow()
  return rows
}

/**
 * @param {{ read: Function, utils: object }} XLSX  SheetJS
 * @param {ArrayBuffer | Uint8Array} data  the file's bytes (a Node Buffer works)
 * @returns {{ name: string, rows: unknown[][] }[]}
 */
function readSheetFile(XLSX, data) {
  const bytes = asBytes(data)
  if (!bytes.length) return []
  if (!isWorkbook(bytes)) return [{ name: 'CSV', rows: csvRows(decodeText(bytes)) }]
  const book = XLSX.read(bytes, { type: 'array', cellDates: false })
  return book.SheetNames.map((name) => ({
    name,
    rows: XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: true, defval: '' }),
  }))
}

module.exports = { SHEET_EXTENSIONS, SHEET_ACCEPT, SHEET_DIALOG_FILTERS, isSheetFileName, csvRows, readSheetFile }
