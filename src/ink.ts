// 線の形を作る。保存しているのは入力した点列で、輪郭は描くたびに計算する(結果はキャッシュ)。
import { getStroke, type StrokeOptions } from 'perfect-freehand'
import { boxOfPts, type Box } from './geometry'
import type { PenType, Stroke } from './types'

/** ペンの種類ごとの書き味。数値は実機で調整する出発点 */
export function penOptions(pen: PenType, size: number, stabilize = 0.4, last = true): StrokeOptions {
  const base = { size, simulatePressure: false, last, smoothing: 0.5 }
  if (pen === 'fountain')
    return { ...base, size: size * 1.35, thinning: 0.6, streamline: stabilize, start: { taper: size * 2 }, end: { taper: size * 4 } }
  if (pen === 'brush')
    return { ...base, size: size * 2.2, thinning: 0.85, streamline: stabilize, start: { taper: size * 5 }, end: { taper: size * 9 } }
  return { ...base, thinning: 0, streamline: stabilize }
}

export function strokeOptions(s: Stroke, last = true, stabilize = 0.4): StrokeOptions {
  if (s.tool === 'pen') return penOptions(s.pen ?? 'ball', s.size, stabilize, last)
  return { size: s.size, thinning: 0, streamline: 0.4, smoothing: 0.5, simulatePressure: false, last }
}

const f = (n: number) => Math.round(n * 100) / 100

/** perfect-freehand の輪郭(多角形)を、角をならした SVG パス文字列にする */
export function outlineToSvg(o: number[][]): string {
  const n = o.length
  if (n < 3) return ''
  let d = `M${f(o[0][0])} ${f(o[0][1])}Q`
  for (let i = 0; i < n; i++) {
    const a = o[i], b = o[(i + 1) % n]
    d += `${f(a[0])} ${f(a[1])} ${f((a[0] + b[0]) / 2)} ${f((a[1] + b[1]) / 2)} `
  }
  return d + 'Z'
}

export function polySvg(pts: number[]): string {
  let d = ''
  for (let i = 0; i < pts.length; i += 3) d += `${i ? 'L' : 'M'}${f(pts[i])} ${f(pts[i + 1])}`
  const n = pts.length
  if (n >= 9 && pts[0] === pts[n - 3] && pts[1] === pts[n - 2]) d += 'Z'
  return d
}

/** 手書き線の塗りつぶし用パス(SVG 文字列) */
export function freehandSvg(s: Stroke, pts = s.pts, last = true, stabilize?: number): string {
  const input: number[][] = []
  for (let i = 0; i < pts.length; i += 3) input.push([pts[i], pts[i + 1], pts[i + 2]])
  return outlineToSvg(getStroke(input, strokeOptions(s, last, stabilize)))
}

const pathCache = new WeakMap<Stroke, Path2D>()
const boxCache = new WeakMap<Stroke, Box>()

export function strokePath(s: Stroke): Path2D {
  let p = pathCache.get(s)
  if (!p) {
    p = new Path2D(s.poly ? polySvg(s.pts) : freehandSvg(s))
    pathCache.set(s, p)
  }
  return p
}

export function strokeBox(s: Stroke): Box {
  let b = boxCache.get(s)
  if (!b) {
    b = boxOfPts(s.pts, s.size * (s.pen === 'brush' ? 1.2 : 0.75))
    boxCache.set(s, b)
  }
  return b
}

/** 1本の線を描く。色は呼び出し側が上書きできる */
export function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke, color = s.color) {
  if (s.poly) {
    ctx.strokeStyle = color
    ctx.lineWidth = s.size
    ctx.lineCap = s.tool === 'pen' ? 'round' : 'butt'
    ctx.lineJoin = 'round'
    ctx.stroke(strokePath(s))
  } else {
    ctx.fillStyle = color
    ctx.fill(strokePath(s))
  }
}

/** 書いている途中の線を描く(キャッシュしない) */
export function drawLive(ctx: CanvasRenderingContext2D, s: Stroke, pts: number[], stabilize: number) {
  if (s.poly) {
    ctx.strokeStyle = s.color
    ctx.lineWidth = s.size
    ctx.lineCap = s.tool === 'pen' ? 'round' : 'butt'
    ctx.lineJoin = 'round'
    ctx.stroke(new Path2D(polySvg(pts)))
  } else {
    ctx.fillStyle = s.color
    ctx.fill(new Path2D(freehandSvg(s, pts, false, stabilize)))
  }
}
