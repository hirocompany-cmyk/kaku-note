// ページの描画部品。画面表示・サムネイル・画像書き出しで共通に使う。
import { getBlob } from './db'
import { drawStroke } from './ink'
import { renderPdfPage } from './pdf'
import { MM, type ImageObj, type Page, type PaperColor, type Stroke, type Template, type TextObj } from './types'

export const PAPER: Record<PaperColor, { bg: string; line: string }> = {
  white: { bg: '#ffffff', line: '#c5d0e0' },
  yellow: { bg: '#fdf6dd', line: '#d9cfa8' },
  dark: { bg: '#1d1e22', line: '#44464f' },
}

export const TEMPLATE_NAMES: Record<Template, string> = {
  blank: '無地',
  ruled: '罫線',
  grid: '方眼',
  dots: 'ドット',
  cornell: 'コーネル',
}

export const HL_ALPHA = 0.42

/** 用紙の罫線を、線分と点の集まりとして返す(画面と PDF 書き出しで共有) */
export function templateGeom(t: Template, w: number, h: number): { lines: number[][]; dots: number[][] } {
  const lines: number[][] = []
  const dots: number[][] = []
  const g = 5 * MM
  if (t === 'ruled') {
    const sp = 8 * MM
    for (let y = 26 * MM; y < h - 10 * MM; y += sp) lines.push([10 * MM, y, w - 10 * MM, y])
  } else if (t === 'grid') {
    const ox = ((w % g) / 2), oy = ((h % g) / 2)
    for (let x = ox; x <= w + 0.01; x += g) lines.push([x, 0, x, h])
    for (let y = oy; y <= h + 0.01; y += g) lines.push([0, y, w, y])
  } else if (t === 'dots') {
    const ox = ((w % g) / 2), oy = ((h % g) / 2)
    for (let y = oy + g; y < h - g / 2; y += g) for (let x = ox + g; x < w - g / 2; x += g) dots.push([x, y])
  } else if (t === 'cornell') {
    const top = 28 * MM, cue = w * 0.28, sum = h - 52 * MM
    lines.push([0, top, w, top], [cue, top, cue, sum], [0, sum, w, sum])
    for (let y = top + 8 * MM; y < sum - 1; y += 8 * MM) lines.push([cue + 3 * MM, y, w - 8 * MM, y])
  }
  return { lines, dots }
}

export function drawPaper(ctx: CanvasRenderingContext2D, page: Page) {
  const bg = page.bg
  if (bg.kind !== 'paper') {
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, page.w, page.h)
    return
  }
  const c = PAPER[bg.color]
  ctx.fillStyle = c.bg
  ctx.fillRect(0, 0, page.w, page.h)
  const { lines, dots } = templateGeom(bg.template, page.w, page.h)
  ctx.strokeStyle = c.line
  ctx.lineWidth = 0.5
  ctx.beginPath()
  for (const [x1, y1, x2, y2] of lines) {
    ctx.moveTo(x1, y1)
    ctx.lineTo(x2, y2)
  }
  ctx.stroke()
  ctx.fillStyle = c.line
  for (const [x, y] of dots) {
    ctx.beginPath()
    ctx.arc(x, y, 0.75, 0, Math.PI * 2)
    ctx.fill()
  }
}

// ---- テキスト ----
export const FONT = 'system-ui, -apple-system, "Hiragino Sans", "Yu Gothic UI", "Noto Sans JP", sans-serif'
export const LINE_H = 1.4
let mctx: CanvasRenderingContext2D | null = null
const measurer = () => (mctx ??= document.createElement('canvas').getContext('2d')!)

/** 文字を幅に収まるよう1文字単位で折り返す */
export function layoutText(text: string, size: number, maxW: number): string[] {
  const m = measurer()
  m.font = `${size}px ${FONT}`
  const out: string[] = []
  for (const para of text.split('\n')) {
    let line = ''
    for (const ch of Array.from(para)) {
      if (line && m.measureText(line + ch).width > maxW) {
        out.push(line)
        line = ch
      } else line += ch
    }
    out.push(line)
  }
  return out
}

export const textHeight = (o: TextObj) => Math.max(1, layoutText(o.text, o.size, o.w).length) * o.size * LINE_H

export function drawText(ctx: CanvasRenderingContext2D, o: TextObj) {
  ctx.font = `${o.size}px ${FONT}`
  ctx.fillStyle = o.color
  ctx.textBaseline = 'alphabetic'
  const lines = layoutText(o.text, o.size, o.w)
  lines.forEach((l, i) => ctx.fillText(l, o.x, o.y + o.size * LINE_H * i + o.size * 1.05))
}

// ---- 画像 ----
const images = new Map<string, HTMLImageElement | Promise<HTMLImageElement>>()

export function loadImage(blobId: string): Promise<HTMLImageElement> {
  const hit = images.get(blobId)
  if (hit instanceof HTMLImageElement) return Promise.resolve(hit)
  if (hit) return hit
  const p = getBlob(blobId).then(
    (b) =>
      new Promise<HTMLImageElement>((res, rej) => {
        if (!b) return rej(new Error('画像が見つかりません'))
        const img = new Image()
        const url = URL.createObjectURL(new Blob([b.buf], { type: b.type }))
        img.onload = () => {
          images.set(blobId, img)
          res(img)
        }
        img.onerror = () => rej(new Error('画像を読み込めません'))
        img.src = url
      }),
  )
  images.set(blobId, p)
  p.catch(() => images.delete(blobId))
  return p
}

/** 読み込み済みならすぐ返す。まだなら読み込みを始めて undefined を返す */
export function imageNow(blobId: string, onReady: () => void): HTMLImageElement | undefined {
  const hit = images.get(blobId)
  if (hit instanceof HTMLImageElement) return hit
  loadImage(blobId).then(onReady, () => {})
  return undefined
}

export function drawImageObj(ctx: CanvasRenderingContext2D, o: ImageObj, img: HTMLImageElement) {
  ctx.drawImage(img, o.x, o.y, o.w, o.h)
}

export const byTool = (strokes: Stroke[], tool: Stroke['tool']) => strokes.filter((s) => s.tool === tool)

/** ページ全体を1枚のキャンバスに描く(サムネイル・画像書き出し用) */
export async function renderPageFull(page: Page, scale: number, opts: { tapeOpen?: boolean } = {}): Promise<HTMLCanvasElement> {
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(page.w * scale))
  c.height = Math.max(1, Math.round(page.h * scale))
  const ctx = c.getContext('2d')!
  ctx.setTransform(scale, 0, 0, scale, 0, 0)
  drawPaper(ctx, page)
  if (page.bg.kind === 'pdf') {
    try {
      const pc = await renderPdfPage(page.bg.blob, page.bg.index, scale)
      if (pc) {
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.drawImage(pc, 0, 0, c.width, c.height)
        ctx.setTransform(scale, 0, 0, scale, 0, 0)
      }
    } catch {
      /* PDF を描けなくても書き込みは描く */
    }
  }
  for (const o of page.objs) {
    if (o.type !== 'image') continue
    try {
      drawImageObj(ctx, o, await loadImage(o.blob))
    } catch {
      /* 画像なしで続行 */
    }
  }
  const hl = byTool(page.strokes, 'highlighter')
  if (hl.length) {
    const t = document.createElement('canvas')
    t.width = c.width
    t.height = c.height
    const tctx = t.getContext('2d')!
    tctx.setTransform(scale, 0, 0, scale, 0, 0)
    for (const s of hl) drawStroke(tctx, s)
    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.globalAlpha = HL_ALPHA
    const dark = page.bg.kind === 'paper' && page.bg.color === 'dark'
    ctx.globalCompositeOperation = dark ? 'source-over' : 'multiply'
    ctx.drawImage(t, 0, 0)
    ctx.restore()
  }
  for (const s of byTool(page.strokes, 'pen')) drawStroke(ctx, s)
  for (const o of page.objs) if (o.type === 'text') drawText(ctx, o)
  ctx.globalAlpha = opts.tapeOpen ? 0.15 : 1
  for (const s of byTool(page.strokes, 'tape')) drawStroke(ctx, s)
  ctx.globalAlpha = 1
  return c
}
