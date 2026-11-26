/**
 * Pull page pictures out of a scanned PDF so they can be read as text.
 * Printer scans are a picture of the page: JPEG, a fax (CCITT), or a bitmap.
 */

'use strict'

const { CCITTFaxDecoder } = require('./ccitt.cjs')

function zlib() {
  return globalThis.process?.getBuiltinModule?.('zlib') || null
}

function inflateBytes(bytes) {
  const z = zlib()
  if (!z) return null
  const cuts = [bytes, bytes.subarray(0, Math.max(0, bytes.length - 1)), bytes.subarray(0, Math.max(0, bytes.length - 2))]
  for (const cut of cuts) {
    try {
      return new Uint8Array(z.inflateSync(Buffer.from(cut)))
    } catch {
      /* the length sometimes includes the newline after the stream */
    }
  }
  return null
}

function crc32(bytes) {
  const z = zlib()
  if (z?.crc32) return z.crc32(Buffer.from(bytes)) >>> 0
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i]
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const body = new Uint8Array(4 + data.length)
  body.set(Buffer.from(type), 0)
  body.set(data, 4)
  const crc = crc32(body)
  const out = new Uint8Array(8 + data.length + 4)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  out.set(body, 4)
  view.setUint32(8 + data.length, crc)
  return out
}

function concat(parts) {
  const size = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** 8-bit gray or RGB pixels, top to bottom. */
function encodePng(width, height, pixels, components) {
  const stride = width * components
  const raw = new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  }
  const z = zlib()
  const compressed = z.deflateSync(Buffer.from(raw))
  const signature = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = new Uint8Array(13)
  const view = new DataView(ihdr.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  ihdr[8] = 8
  ihdr[9] = components === 1 ? 0 : 2
  return concat([signature, pngChunk('IHDR', ihdr), pngChunk('IDAT', compressed), pngChunk('IEND', new Uint8Array())])
}

function paeth(left, up, upLeft) {
  const estimate = left + up - upLeft
  const dl = Math.abs(estimate - left)
  const du = Math.abs(estimate - up)
  const dul = Math.abs(estimate - upLeft)
  if (dl <= du && dl <= dul) return left
  if (du <= dul) return up
  return upLeft
}

function undoPredictor(bytes, width, components, predictor) {
  if (!predictor || predictor === 1) return bytes
  const stride = width * components
  if (predictor === 2) {
    const out = new Uint8Array(bytes.length)
    const rows = Math.floor(bytes.length / stride)
    for (let row = 0; row < rows; row += 1) {
      for (let i = 0; i < stride; i += 1) {
        const left = i >= components ? out[row * stride + i - components] : 0
        out[row * stride + i] = (bytes[row * stride + i] + left) & 255
      }
    }
    return out
  }
  if (predictor < 10 || predictor > 15) return bytes
  const rows = Math.floor(bytes.length / (stride + 1))
  const out = new Uint8Array(rows * stride)
  let prev = new Uint8Array(stride)
  for (let row = 0; row < rows; row += 1) {
    const filter = bytes[row * (stride + 1)]
    const src = bytes.subarray(row * (stride + 1) + 1, row * (stride + 1) + 1 + stride)
    const dest = out.subarray(row * stride, (row + 1) * stride)
    for (let i = 0; i < stride; i += 1) {
      const left = i >= components ? dest[i - components] : 0
      const up = prev[i] || 0
      const upLeft = i >= components ? prev[i - components] || 0 : 0
      let value = src[i]
      if (filter === 1) value = (value + left) & 255
      else if (filter === 2) value = (value + up) & 255
      else if (filter === 3) value = (value + ((left + up) >> 1)) & 255
      else if (filter === 4) value = (value + paeth(left, up, upLeft)) & 255
      dest[i] = value
    }
    prev = dest.slice()
  }
  return out
}

function numName(dict, name) {
  const match = new RegExp(`/${name}\\s+(-?\\d+)(?!\\s+\\d+\\s+R)`).exec(dict)
  return match ? Number(match[1]) : 0
}

function flagName(dict, name) {
  return new RegExp(`/${name}\\s+true`).test(dict)
}

function nestedDict(dict, key) {
  const at = dict.indexOf(key)
  if (at < 0) return ''
  const start = dict.indexOf('<<', at)
  if (start < 0 || start > at + key.length + 12) return ''
  let depth = 0
  for (let i = start; i < dict.length - 1; i += 1) {
    if (dict[i] === '<' && dict[i + 1] === '<') {
      depth += 1
      i += 1
      continue
    }
    if (dict[i] === '>' && dict[i + 1] === '>') {
      depth -= 1
      if (depth === 0) return dict.slice(start + 2, i)
      i += 1
    }
  }
  return ''
}

function filtersOf(dict) {
  const array = /\/Filter\s*\[([^\]]+)\]/.exec(dict)
  if (array) return [...array[1].matchAll(/\/([A-Za-z0-9]+)/g)].map((match) => match[1])
  const one = /\/Filter\s*\/([A-Za-z0-9]+)/.exec(dict)
  return one ? [one[1]] : []
}

function decodeParms(dict) {
  const body = nestedDict(dict, '/DecodeParms')
  return {
    k: numName(body, 'K'),
    columns: numName(body, 'Columns'),
    rows: numName(body, 'Rows'),
    predictor: numName(body, 'Predictor'),
    colors: numName(body, 'Colors'),
    blackIs1: flagName(body, 'BlackIs1'),
    endOfLine: flagName(body, 'EndOfLine'),
    encodedByteAlign: flagName(body, 'EncodedByteAlign'),
    endOfBlock: !/\/EndOfBlock\s+false/.test(body),
  }
}

function componentsOf(dict, parms) {
  if (parms.colors) return parms.colors
  if (/\/DeviceRGB/.test(dict) || /\/CalRGB/.test(dict)) return 3
  if (/\/DeviceCMYK/.test(dict)) return 4
  return 1
}

function unpackBits(bytes, width, height, bits, components) {
  if (bits === 8) return bytes
  if (bits !== 1 || components !== 1) return null
  const out = new Uint8Array(width * height)
  const rowBytes = Math.ceil(width / 8)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const bit = (bytes[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1
      out[y * width + x] = bit ? 255 : 0
    }
  }
  return out
}

function cmykToRgb(bytes, width, height) {
  const out = new Uint8Array(width * height * 3)
  for (let i = 0, j = 0; i < width * height; i += 1, j += 4) {
    const k = bytes[j + 3]
    out[i * 3] = 255 - Math.min(255, bytes[j] + k)
    out[i * 3 + 1] = 255 - Math.min(255, bytes[j + 1] + k)
    out[i * 3 + 2] = 255 - Math.min(255, bytes[j + 2] + k)
  }
  return out
}

function pngFromPixels(width, height, pixels, components) {
  if (components === 4) return { mime: 'image/png', bytes: encodePng(width, height, cmykToRgb(pixels, width, height), 3), width, height }
  if (components !== 1 && components !== 3) return null
  return { mime: 'image/png', bytes: encodePng(width, height, pixels, components), width, height }
}

function decodeCcitt(bytes, width, height, parms) {
  let index = 0
  const source = {
    next() {
      if (index >= bytes.length) return -1
      const value = bytes[index]
      index += 1
      return value
    },
  }
  const decoder = new CCITTFaxDecoder(source, {
    K: parms.k || 0,
    EndOfLine: parms.endOfLine,
    EncodedByteAlign: parms.encodedByteAlign,
    Columns: parms.columns || width,
    Rows: parms.rows || height,
    EndOfBlock: parms.endOfBlock,
    BlackIs1: parms.blackIs1,
  })
  const packed = []
  let next = decoder.readNextChar()
  while (next >= 0 && packed.length < width * height) {
    packed.push(next)
    next = decoder.readNextChar()
  }
  const columns = parms.columns || width
  const rows = parms.rows || height || Math.floor((packed.length * 8) / columns)
  if (!columns || !rows) return null
  const gray = new Uint8Array(columns * rows)
  let bit = 0
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      const byte = packed[bit >> 3] || 0
      const on = (byte >> (7 - (bit & 7))) & 1
      gray[y * columns + x] = on ? 255 : 0
      bit += 1
    }
  }
  return pngFromPixels(columns, rows, gray, 1)
}

function imageFromStream(dict, bytes) {
  let filters = filtersOf(dict)
  let data = bytes
  if (filters[0] === 'FlateDecode') {
    data = inflateBytes(data)
    if (!data) return null
    filters = filters.slice(1)
  }
  if (data[0] === 0xff && data[1] === 0xd8) return { mime: 'image/jpeg', bytes: data, width: numName(dict, 'Width'), height: numName(dict, 'Height') }
  if (data.length > 8 && data[0] === 137 && data[1] === 80) return { mime: 'image/png', bytes: data, width: numName(dict, 'Width'), height: numName(dict, 'Height') }
  const width = numName(dict, 'Width')
  const height = numName(dict, 'Height')
  const parms = decodeParms(dict)
  if (filters.includes('CCITTFaxDecode')) return decodeCcitt(data, width, height, parms)
  if (filters.includes('DCTDecode') || filters.includes('JPXDecode')) return null
  if (filters.length && !filters.includes('FlateDecode')) return null
  const bits = numName(dict, 'BitsPerComponent') || parms.bits || 8
  const components = componentsOf(dict, parms)
  const predicted = undoPredictor(data, width, components, parms.predictor)
  const pixels = unpackBits(predicted, width, height, bits, components)
  if (!pixels || !width || !height) return null
  const image = pngFromPixels(width, height, pixels.subarray(0, width * height * (components === 4 ? 4 : components === 1 && bits === 1 ? 1 : components)), components === 4 ? 4 : bits === 1 ? 1 : components)
  if (image && /\/Decode\s*\[\s*1\s+0\s*\]/.test(dict)) {
    /* leave the pixels; a reversed decode is uncommon on a page scan */
  }
  return image
}

/** Integer objects such as `5 0 obj 3276 endobj`, used when a scan stores the page size by reference. */
function indirectInts(raw) {
  const values = new Map()
  const re = /(?:^|[\r\n])(\d+)\s+\d+\s+obj\s+(\d+)\s+endobj/g
  let match
  while ((match = re.exec(raw))) values.set(match[1], Number(match[2]))
  return values
}

function directDict(dict, ints) {
  return dict.replace(/\/(Width|Height|Length|BitsPerComponent)\s+(\d+)\s+\d+\s+R/g, (full, name, id) => {
    const value = ints.get(id)
    return value ? `/${name} ${value}` : full
  })
}

function streamSkip(raw, at) {
  if (raw.startsWith('stream\r\n', at)) return 8
  if (raw.startsWith('stream\n', at) || raw.startsWith('stream\r', at)) return 7
  return 0
}

function jpegFallbacks(data) {
  const found = []
  for (let i = 0; i < data.length - 1; i += 1) {
    if (data[i] !== 0xff || data[i + 1] !== 0xd8) continue
    const limit = Math.min(data.length - 1, i + 15000000)
    for (let j = i + 2; j < limit; j += 1) {
      if (data[j] === 0xff && data[j + 1] === 0xd9) {
        const size = j + 2 - i
        if (size > 30000) found.push({ mime: 'image/jpeg', bytes: data.slice(i, j + 2), width: 0, height: 0 })
        i = j + 1
        break
      }
    }
  }
  return found
}

/**
 * Pictures big enough to be a contract page, in file order.
 * A scan stores each page as a JPEG whose size is a separate object, and the
 * picture itself can contain the letters "endobj", so the page is taken from
 * the image dictionary and its length rather than from the next endobj.
 */
function pdfPageImages(buffer) {
  const data = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  const raw = new TextDecoder('latin1').decode(data)
  const ints = indirectInts(raw)
  const images = []
  let from = 0
  while (from < raw.length) {
    const at = raw.indexOf('/Subtype', from)
    if (at < 0) break
    if (!/\/Subtype\s*\/Image\b/.test(raw.slice(at, at + 24))) {
      from = at + 8
      continue
    }
    const dictStart = raw.lastIndexOf('<<', at)
    const streamAt = raw.indexOf('stream', at)
    if (dictStart < 0 || streamAt < 0 || streamAt - dictStart > 1200) {
      from = at + 8
      continue
    }
    const skip = streamSkip(raw, streamAt)
    const dict = directDict(raw.slice(dictStart, streamAt), ints)
    const length = numName(dict, 'Length')
    const abs = streamAt + skip
    if (!skip || !length || length > 20000000 || abs + length > data.length) {
      from = at + 8
      continue
    }
    try {
      const image = imageFromStream(dict, data.subarray(abs, abs + length))
      if (image?.bytes?.length) images.push(image)
    } catch {
      /* one bad picture should not hide the rest of the contract */
    }
    from = abs + length
  }
  const pages = images.length ? images : jpegFallbacks(data)
  const big = pages.filter((image) => !image.width || !image.height || Math.min(image.width, image.height) >= 400)
  return (big.length ? big : pages).slice(0, 8)
}

module.exports = { pdfPageImages, encodePng }
