// 書き出し(注釈つき PDF・画像)と、全データのバックアップ / 復元。
import { BlendMode, LineCapStyle, PDFDocument, rgb, type PDFImage, type PDFPage } from '@cantoo/pdf-lib'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { allBlobs, allItems, allPages, getBlob, putBlob, putItem, putPages } from './db'
import { mapPts } from './geometry'
import { freehandSvg, polySvg } from './ink'
import { drawText, HL_ALPHA, loadImage, PAPER, renderPageFull, templateGeom, textHeight } from './render'
import type { BlobRec, Item, Page, Stroke } from './types'

function hex(c: string) {
  const m = /^#?([0-9a-f]{6})/i.exec(c)
  const n = m ? parseInt(m[1], 16) : 0
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255)
}

/** 画面の座標(左上が原点・下向きが正)を、PDF ページの座標へ移す関数を作る */
function viewToSvg(pg: PDFPage): (x: number, y: number) => [number, number] {
  const box = pg.getCropBox()
  const rot = ((pg.getRotation().angle % 360) + 360) % 360
  const { x: bx, y: by, width: bw, height: bh } = box
  // 戻り値は drawSvgPath 用: x はそのまま、y は符号を反転した値
  if (rot === 90) return (vx, vy) => [bx + vy, -(by + vx)]
  if (rot === 180) return (vx, vy) => [bx + bw - vx, -(by + vy)]
  if (rot === 270) return (vx, vy) => [bx + bw - vy, -(by + bh - vx)]
  return (vx, vy) => [bx + vx, -(by + bh - vy)]
}

function drawStrokePdf(pg: PDFPage, s: Stroke, tf: (x: number, y: number) => [number, number]) {
  const moved: Stroke = { ...s, pts: mapPts(s.pts, tf) }
  const color = hex(s.color)
  const hl = s.tool === 'highlighter'
  const common = { x: 0, y: 0, opacity: hl ? HL_ALPHA : 1, borderOpacity: hl ? HL_ALPHA : 1, blendMode: hl ? BlendMode.Multiply : BlendMode.Normal }
  if (s.poly) {
    pg.drawSvgPath(polySvg(moved.pts), {
      ...common, borderColor: color, borderWidth: s.size, borderLineCap: s.tool === 'pen' ? LineCapStyle.Round : LineCapStyle.Butt,
    })
  } else {
    const d = freehandSvg(moved)
    if (d) pg.drawSvgPath(d, { ...common, color })
  }
}

async function embedImage(out: PDFDocument, blob: BlobRec): Promise<PDFImage> {
  if (/png/i.test(blob.type)) return out.embedPng(blob.buf)
  if (/jpe?g/i.test(blob.type)) return out.embedJpg(blob.buf)
  // そのほかの形式は PNG に変換してから埋め込む
  const img = await loadImage(blob.id)
  const c = document.createElement('canvas')
  c.width = img.naturalWidth
  c.height = img.naturalHeight
  c.getContext('2d')!.drawImage(img, 0, 0)
  return out.embedPng(c.toDataURL('image/png'))
}

/** ノートを注釈つき PDF にする。元の PDF ページはそのまま使い、手書きは線のデータとして重ねる */
export async function exportPdf(pages: Page[], onProgress?: (done: number, total: number) => void): Promise<Uint8Array> {
  const out = await PDFDocument.create()
  const srcs = new Map<string, PDFDocument>()
  const imgs = new Map<string, PDFImage>()
  let done = 0
  for (const page of pages) {
    let pg: PDFPage
    if (page.bg.kind === 'pdf') {
      let src = srcs.get(page.bg.blob)
      if (!src) {
        const b = await getBlob(page.bg.blob)
        if (!b) throw new Error('元の PDF が見つかりません')
        src = await PDFDocument.load(b.buf, { ignoreEncryption: true })
        srcs.set(page.bg.blob, src)
      }
      const [cp] = await out.copyPages(src, [page.bg.index])
      pg = out.addPage(cp)
    } else {
      pg = out.addPage([page.w, page.h])
      const c = PAPER[page.bg.color]
      pg.drawRectangle({ x: 0, y: 0, width: page.w, height: page.h, color: hex(c.bg) })
      const g = templateGeom(page.bg.template, page.w, page.h)
      for (const [x1, y1, x2, y2] of g.lines)
        pg.drawLine({ start: { x: x1, y: page.h - y1 }, end: { x: x2, y: page.h - y2 }, thickness: 0.5, color: hex(c.line) })
      for (const [x, y] of g.dots) pg.drawCircle({ x, y: page.h - y, size: 0.75, color: hex(c.line) })
    }
    const tf = viewToSvg(pg)
    const box = pg.getCropBox()
    const place = (x: number, y: number, w: number, h: number) => ({ x: box.x + x, y: box.y + box.height - y - h, width: w, height: h })

    for (const o of page.objs) {
      if (o.type !== 'image') continue
      let im = imgs.get(o.blob)
      if (!im) {
        const b = await getBlob(o.blob)
        if (!b) continue
        im = await embedImage(out, b)
        imgs.set(o.blob, im)
      }
      pg.drawImage(im, place(o.x, o.y, o.w, o.h))
    }
    for (const tool of ['highlighter', 'pen'] as const)
      for (const s of page.strokes) if (s.tool === tool) drawStrokePdf(pg, s, tf)
    // 打ち込んだ文字は、日本語フォントを埋め込まずに済むよう画像にして貼る
    for (const o of page.objs) {
      if (o.type !== 'text') continue
      const k = 3
      const h = textHeight(o)
      const c = document.createElement('canvas')
      c.width = Math.ceil((o.w + 4) * k)
      c.height = Math.ceil((h + 4) * k)
      const ctx = c.getContext('2d')!
      ctx.setTransform(k, 0, 0, k, -o.x * k, -o.y * k)
      drawText(ctx, o)
      pg.drawImage(await out.embedPng(c.toDataURL('image/png')), place(o.x, o.y, o.w + 4, h + 4))
    }
    for (const s of page.strokes) if (s.tool === 'tape') drawStrokePdf(pg, s, tf)
    onProgress?.(++done, pages.length)
    if (done % 5 === 0) await new Promise((r) => setTimeout(r)) // 画面を固めない
  }
  return out.save()
}

export async function exportPng(page: Page): Promise<Blob> {
  const c = await renderPageFull(page, Math.min(3, Math.sqrt(12_000_000 / (page.w * page.h))))
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('画像を作れません'))), 'image/png'))
}

/** ファイルを保存する。iPad では共有シート、PC ではダウンロードになる */
export async function saveFile(data: Blob | Uint8Array, name: string, type: string) {
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart], { type })
  const file = new File([blob], name, { type })
  const coarse = matchMedia('(pointer: coarse)').matches
  if (coarse && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] })
      return
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
    }
  }
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
}

export const safeName = (s: string) => s.replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) || 'note'

// ---------- バックアップ ----------
interface Manifest {
  app: 'kaku-note'
  version: 1
  exportedAt: number
  items: Item[]
  blobs: { id: string; type: string }[]
}

export async function makeBackup(): Promise<Uint8Array> {
  const [items, pages, blobs] = await Promise.all([allItems(), allPages(), allBlobs()])
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {}
  const manifest: Manifest = { app: 'kaku-note', version: 1, exportedAt: Date.now(), items, blobs: blobs.map((b) => ({ id: b.id, type: b.type })) }
  files['manifest.json'] = strToU8(JSON.stringify(manifest))
  for (const p of pages) files[`pages/${p.id}.json`] = strToU8(JSON.stringify(p))
  // PDF や画像はすでに圧縮済みなので、そのまま格納する
  for (const b of blobs) files[`blobs/${b.id}`] = [new Uint8Array(b.buf), { level: 0 }]
  return zipSync(files)
}

/** バックアップを読み込む。同じ ID のものは上書きし、それ以外は残す(消すことはしない) */
export async function restoreBackup(buf: ArrayBuffer): Promise<{ items: number; pages: number }> {
  const z = unzipSync(new Uint8Array(buf))
  if (!z['manifest.json']) throw new Error('かくノートのバックアップではありません')
  const m = JSON.parse(strFromU8(z['manifest.json'])) as Manifest
  if (m.app !== 'kaku-note') throw new Error('かくノートのバックアップではありません')
  for (const b of m.blobs) {
    const u = z[`blobs/${b.id}`]
    if (u) await putBlob({ id: b.id, type: b.type, buf: u.slice().buffer as ArrayBuffer })
  }
  const pages: Page[] = []
  for (const k of Object.keys(z)) if (k.startsWith('pages/')) pages.push(JSON.parse(strFromU8(z[k])))
  await putPages(pages)
  for (const it of m.items) await putItem(it)
  return { items: m.items.length, pages: pages.length }
}
