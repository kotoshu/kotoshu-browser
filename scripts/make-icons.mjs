#!/usr/bin/env node
// Generates the four extension icons (16, 32, 48, 128 px) as PNG files
// under assets/icons/. Zero dependencies: a small RGBA rasteriser plus a
// minimal PNG encoder (zlib deflate + CRC32).
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'assets', 'icons')
const SIZES = [16, 32, 48, 128]

const INK = [19, 42, 34]        // #132a22 deep ink green
const PAPER = [242, 247, 244]   // #f2f7f4 off-white

function crc32(buf) {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]
    for (let k = 0; k < 8; k++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([length, typeBuf, data, crcBuf])
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8   // bit depth
  ihdr[9] = 6   // colour type RGBA
  ihdr[10] = 0  // compression
  ihdr[11] = 0  // filter
  ihdr[12] = 0  // interlace
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0 // filter type: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function clamp01(value) {
  return Math.max(0, Math.min(1, value))
}

// Signed distance from point (x, y) to a line segment (ax, ay)-(bx, by).
function segmentDistance(x, y, ax, ay, bx, by) {
  const vx = bx - ax
  const vy = by - ay
  const wx = x - ax
  const wy = y - ay
  const len2 = vx * vx + vy * vy || 1
  const t = clamp01((wx * vx + wy * vy) / len2)
  const dx = x - (ax + t * vx)
  const dy = y - (ay + t * vy)
  return Math.hypot(dx, dy)
}

function roundRectCoverage(x, y, x0, y0, x1, y1, radius) {
  // Pixel centre sampling with 1px anti-aliased edge.
  const cx = Math.max(x0 + radius, Math.min(x1 - radius, x))
  const cy = Math.max(y0 + radius, Math.min(y1 - radius, y))
  const dist = Math.hypot(x - cx, y - cy) - radius
  if (x < x0 - 1 || x > x1 + 1 || y < y0 - 1 || y > y1 + 1) return 0
  // Inside the straight-edged interior the distance is negative.
  const edge = Math.min(x - x0, x1 - x, y - y0, y1 - y)
  const d = edge < radius ? dist : -edge
  return clamp01(0.5 - d)
}

function blend(dst, offset, colour, coverage) {
  if (coverage <= 0) return
  const [r, g, b] = colour
  const a = Math.min(1, coverage)
  dst[offset] = Math.round(dst[offset] * (1 - a) + r * a)
  dst[offset + 1] = Math.round(dst[offset + 1] * (1 - a) + g * a)
  dst[offset + 2] = Math.round(dst[offset + 2] * (1 - a) + b * a)
  dst[offset + 3] = Math.round(dst[offset + 3] * (1 - a) + 255 * a)
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4)
  const pad = size * 0.06
  const x0 = pad
  const y0 = pad
  const x1 = size - pad
  const y1 = size - pad
  const radius = size * 0.22

  // Letter K geometry, in unit coordinates scaled to the canvas.
  const S = (value) => value * size
  const stroke = S(0.115)
  const stem = [S(0.33), S(0.25), S(0.33), S(0.75)]
  const armUp = [S(0.345), S(0.5), S(0.69), S(0.25)]
  const armDown = [S(0.345), S(0.5), S(0.69), S(0.75)]

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const x = px + 0.5
      const y = py + 0.5
      const offset = (py * size + px) * 4
      const bg = roundRectCoverage(x, y, x0, y0, x1, y1, radius)
      if (bg > 0) blend(rgba, offset, INK, bg)
      const d = Math.min(
        segmentDistance(x, y, stem[0], stem[1], stem[2], stem[3]),
        segmentDistance(x, y, armUp[0], armUp[1], armUp[2], armUp[3]),
        segmentDistance(x, y, armDown[0], armDown[1], armDown[2], armDown[3]),
      )
      const glyph = clamp01(stroke / 2 - d + 0.5)
      if (glyph > 0) blend(rgba, offset, PAPER, glyph * Math.max(bg, glyph))
    }
  }
  return encodePng(size, size, rgba)
}

mkdirSync(outDir, { recursive: true })
for (const size of SIZES) {
  const file = path.join(outDir, `icon${size}.png`)
  writeFileSync(file, renderIcon(size))
  console.log(`wrote ${path.relative(root, file)}`)
}
