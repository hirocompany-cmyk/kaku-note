// 依存なしでアプリアイコン(PNG)を生成する
import { deflateSync } from 'node:zlib'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public')
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]) }
const distSeg = (px, py, ax, ay, bx, by) => { const dx = bx - ax, dy = by - ay; let t = ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy); t = Math.max(0, Math.min(1, t)); return Math.hypot(px - ax - t * dx, py - ay - t * dy) }
function png(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size)
  // 手書きの波線（ノートに引いた一筆）
  const pts = []
  for (let i = 0; i <= 40; i++) { const t = i / 40; pts.push([0.2 + 0.6 * t, 0.56 + 0.16 * Math.sin(t * Math.PI * 2.2) * (1 - t * 0.3) - 0.1 * t]) }
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size, v = (y + 0.5) / size
      let r = 47 + (20 * v) | 0, g = 111 - (25 * v) | 0, b = 237
      let d = 1
      for (let i = 0; i < pts.length - 1; i++) d = Math.min(d, distSeg(u, v, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]))
      const a = Math.max(0, Math.min(1, (0.045 - d) * size / 1.5))
      r = r + (255 - r) * a; g = g + (255 - g) * a; b = b + (255 - b) * a
      const o = y * (size * 4 + 1) + 1 + x * 4
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = 255
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
for (const [name, s] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) writeFileSync(join(out, name), png(s))
console.log('icons ok')
