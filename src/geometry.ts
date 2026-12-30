// 画面に依存しない幾何計算(当たり判定・消しゴム・投げ縄・図形認識)。
// 点列は [x, y, 筆圧, x, y, 筆圧, ...] の平らな配列。

export type Box = [number, number, number, number] // x0, y0, x1, y1

export function boxOfPts(pts: number[], pad = 0): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (let i = 0; i < pts.length; i += 3) {
    const x = pts[i], y = pts[i + 1]
    if (x < x0) x0 = x
    if (y < y0) y0 = y
    if (x > x1) x1 = x
    if (y > y1) y1 = y
  }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad]
}

export const unionBox = (a: Box | null, b: Box): Box =>
  a ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : b

export const inBox = (b: Box, x: number, y: number, pad = 0) =>
  x >= b[0] - pad && x <= b[2] + pad && y >= b[1] - pad && y <= b[3] + pad

export function distSegPoint(ax: number, ay: number, bx: number, by: number, px: number, py: number): number {
  const dx = bx - ax, dy = by - ay
  const l2 = dx * dx + dy * dy
  let t = l2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / l2
  t = t < 0 ? 0 : t > 1 ? 1 : t
  return Math.hypot(px - ax - t * dx, py - ay - t * dy)
}

/** 点列のどこかが、中心 (cx, cy)・半径 r の円に触れているか */
export function strokeHit(pts: number[], cx: number, cy: number, r: number): boolean {
  if (pts.length === 3) return Math.hypot(pts[0] - cx, pts[1] - cy) <= r
  for (let i = 0; i + 5 < pts.length; i += 3) {
    if (distSegPoint(pts[i], pts[i + 1], pts[i + 3], pts[i + 4], cx, cy) <= r) return true
  }
  return false
}

/**
 * 精密消しゴム: 円の中に入った部分だけを切り取り、残りを複数の点列に分ける。
 * 変化がなければ null、全部消えたら空配列を返す。
 */
export function erasePrecise(pts: number[], cx: number, cy: number, r: number): number[][] | null {
  const n = pts.length / 3
  const inside = (i: number) => Math.hypot(pts[i * 3] - cx, pts[i * 3 + 1] - cy) < r
  if (n === 1) return inside(0) ? [] : null
  const out: number[][] = []
  let cur: number[] | null = null
  let changed = false
  if (!inside(0)) cur = [pts[0], pts[1], pts[2]]
  else changed = true
  for (let i = 0; i < n - 1; i++) {
    const ax = pts[i * 3], ay = pts[i * 3 + 1], ap = pts[i * 3 + 2]
    const bx = pts[i * 3 + 3], by = pts[i * 3 + 4], bp = pts[i * 3 + 5]
    const ia = inside(i), ib = inside(i + 1)
    const dx = bx - ax, dy = by - ay
    const fx = ax - cx, fy = ay - cy
    const a = dx * dx + dy * dy
    const b = 2 * (fx * dx + fy * dy)
    const c = fx * fx + fy * fy - r * r
    const disc = b * b - 4 * a * c
    let ts: number[] = []
    if (a > 0 && disc > 0) {
      const sq = Math.sqrt(disc)
      const t1 = (-b - sq) / (2 * a), t2 = (-b + sq) / (2 * a)
      if (!ia && !ib) {
        // 両端とも外: 2点で横切る場合だけ切る
        if (t1 > 0 && t2 < 1 && t2 - t1 > 1e-6) ts = [t1, t2]
      } else if (!ia && ib) ts = [Math.min(1, Math.max(0, t1))]
      else if (ia && !ib) ts = [Math.min(1, Math.max(0, t2))]
    }
    const at = (t: number) => [ax + dx * t, ay + dy * t, ap + (bp - ap) * t]
    let outside = !ia
    for (const t of ts) {
      changed = true
      if (outside) {
        cur!.push(...at(t))
        out.push(cur!)
        cur = null
      } else {
        cur = at(t)
      }
      outside = !outside
    }
    if (ia && ib) changed = true
    if (outside && cur) cur.push(bx, by, bp)
    else if (!ib) cur = cur ?? [bx, by, bp] // 数値誤差の保険
  }
  if (cur) out.push(cur)
  if (!changed) return null
  return out.filter((p) => p.length >= 6)
}

/** 標準消しゴム: 円に入った点を落とし、残った点の並びごとに分ける(境界の補間はしない) */
export function eraseStandard(pts: number[], cx: number, cy: number, r: number): number[][] | null {
  const n = pts.length / 3
  const out: number[][] = []
  let cur: number[] = []
  let changed = false
  for (let i = 0; i < n; i++) {
    const x = pts[i * 3], y = pts[i * 3 + 1]
    let hit = Math.hypot(x - cx, y - cy) < r
    // 点の間隔が広い線(図形など)でも、消しゴムが線分に触れたらその区間を落とす
    if (!hit && i + 1 < n && distSegPoint(x, y, pts[i * 3 + 3], pts[i * 3 + 4], cx, cy) < r) {
      changed = true
      cur.push(x, y, pts[i * 3 + 2])
      if (cur.length >= 6) out.push(cur)
      cur = []
      continue
    }
    if (hit) {
      changed = true
      if (cur.length >= 6) out.push(cur)
      cur = []
    } else cur.push(x, y, pts[i * 3 + 2])
  }
  if (cur.length >= 6) out.push(cur)
  if (n === 1) return changed ? [] : null
  return changed ? out : null
}

/** 多角形 poly ([x, y, x, y, ...]) の内側か */
export function pointInPoly(x: number, y: number, poly: number[]): boolean {
  let inside = false
  const n = poly.length / 2
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i * 2], yi = poly[i * 2 + 1], xj = poly[j * 2], yj = poly[j * 2 + 1]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/** 点列のどれか1点でも多角形の内側にあれば true(「触れたら選択」) */
export function ptsTouchPoly(pts: number[], poly: number[]): boolean {
  for (let i = 0; i < pts.length; i += 3) if (pointInPoly(pts[i], pts[i + 1], poly)) return true
  return false
}

export function pathLength(pts: number[]): number {
  let l = 0
  for (let i = 0; i + 5 < pts.length; i += 3) l += Math.hypot(pts[i + 3] - pts[i], pts[i + 4] - pts[i + 1])
  return l
}

/** Ramer–Douglas–Peucker 法で点を間引く。入出力は [x, y][] */
function rdp(p: number[][], eps: number): number[][] {
  if (p.length < 3) return p
  let maxD = 0, idx = 0
  const [ax, ay] = p[0], [bx, by] = p[p.length - 1]
  for (let i = 1; i < p.length - 1; i++) {
    const d = distSegPoint(ax, ay, bx, by, p[i][0], p[i][1])
    if (d > maxD) (maxD = d), (idx = i)
  }
  if (maxD <= eps) return [p[0], p[p.length - 1]]
  return [...rdp(p.slice(0, idx + 1), eps).slice(0, -1), ...rdp(p.slice(idx), eps)]
}

export interface Shape {
  kind: 'line' | 'ellipse' | 'rect' | 'triangle'
  /** 図形を表す点列(3つ組)。閉じた図形は始点を最後にも入れる */
  pts: number[]
}

/** 手描きの線を、直線・楕円・四角形・三角形のどれかに整える。当てはまらなければ null */
export function recognizeShape(pts: number[]): Shape | null {
  const n = pts.length / 3
  if (n < 4) return null
  const p: number[][] = []
  for (let i = 0; i < n; i++) p.push([pts[i * 3], pts[i * 3 + 1]])
  const [x0, y0, x1, y1] = boxOfPts(pts)
  const diag = Math.hypot(x1 - x0, y1 - y0)
  if (diag < 8) return null
  const first = p[0], last = p[n - 1]
  const gap = Math.hypot(last[0] - first[0], last[1] - first[1])
  const len = pathLength(pts)
  const tri = (v: number[][]) => v.flatMap(([x, y]) => [x, y, 0.5])

  if (gap > diag * 0.25) {
    // 開いた線: 弦からのずれが小さければ直線
    let dev = 0
    for (const [x, y] of p) dev = Math.max(dev, distSegPoint(first[0], first[1], last[0], last[1], x, y))
    if (dev < gap * 0.09 && len < gap * 1.25) return { kind: 'line', pts: tri([first, last]) }
    return null
  }

  // 閉じた線: まず楕円かどうか
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2
  const rx = (x1 - x0) / 2, ry = (y1 - y0) / 2
  if (rx < 3 || ry < 3) return null
  let err = 0
  for (const [x, y] of p) err += Math.abs(Math.hypot((x - cx) / rx, (y - cy) / ry) - 1)
  err /= n
  if (err < 0.085) {
    const v: number[][] = []
    for (let i = 0; i <= 72; i++) {
      const a = (i / 72) * Math.PI * 2
      v.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)])
    }
    return { kind: 'ellipse', pts: tri(v) }
  }

  // 多角形: 角を数える
  let corners = rdp([...p, p[0]], diag * 0.09).slice(0, -1)
  // 始点付近にできる余分な角をまとめる
  const merged: number[][] = []
  for (const c of corners) {
    if (merged.every((m) => Math.hypot(m[0] - c[0], m[1] - c[1]) > diag * 0.12)) merged.push(c)
  }
  corners = merged
  if (corners.length === 3) return { kind: 'triangle', pts: tri([...corners, corners[0]]) }
  if (corners.length === 4) {
    // 辺がほぼ水平・垂直なら、きれいな長方形にそろえる
    const axis = corners.every((c, i) => {
      const d = corners[(i + 1) % 4]
      const ang = Math.abs(Math.atan2(d[1] - c[1], d[0] - c[0])) % (Math.PI / 2)
      return Math.min(ang, Math.PI / 2 - ang) < 0.3
    })
    if (axis) return { kind: 'rect', pts: tri([[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]) }
    return { kind: 'rect', pts: tri([...corners, corners[0]]) }
  }
  return null
}

/** ぐしゃぐしゃ書き(消去ジェスチャー)かどうか: 往復が多く、枠に対して線が長い */
export function isScribble(pts: number[]): boolean {
  const n = pts.length / 3
  if (n < 12) return false
  const [x0, y0, x1, y1] = boxOfPts(pts)
  const diag = Math.hypot(x1 - x0, y1 - y0)
  if (diag < 10 || pathLength(pts) < diag * 4.5) return false
  // 進む向き(横方向)が反転した回数を数える
  let flips = 0, dir = 0, run = 0
  for (let i = 1; i < n; i++) {
    const dx = pts[i * 3] - pts[i * 3 - 3]
    run += dx
    if (Math.abs(run) > diag * 0.12) {
      const d = Math.sign(run)
      if (dir !== 0 && d !== dir) flips++
      dir = d
      run = 0
    }
  }
  return flips >= 5
}

export function mapPts(pts: number[], fn: (x: number, y: number) => [number, number]): number[] {
  const out = new Array<number>(pts.length)
  for (let i = 0; i < pts.length; i += 3) {
    const [x, y] = fn(pts[i], pts[i + 1])
    out[i] = x
    out[i + 1] = y
    out[i + 2] = pts[i + 2]
  }
  return out
}

/** ペンの寝かせ具合。立てている=0、大きく寝かせている=1 */
export function tiltOf(e: { altitudeAngle?: number; tiltX?: number; tiltY?: number }): number {
  let alt = e.altitudeAngle
  if (typeof alt !== 'number') {
    const tx = ((e.tiltX ?? 0) * Math.PI) / 180, ty = ((e.tiltY ?? 0) * Math.PI) / 180
    if (!tx && !ty) return 0
    alt = Math.atan(1 / Math.hypot(Math.tan(tx), Math.tan(ty)))
  }
  const deg = (alt * 180) / Math.PI
  return Math.max(0, Math.min(1, (60 - deg) / 35))
}

