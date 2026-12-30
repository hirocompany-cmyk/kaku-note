// エディタ本体。React には依存せず、キャンバスと入力を直接扱う。
import { delPage, putBlob, putItem, putPage, putPages } from './db'
import {
  boxOfPts, erasePrecise, eraseStandard, inBox, isScribble, mapPts, pathLength, pointInPoly, ptsTouchPoly,
  recognizeShape, strokeHit, unionBox, type Box, type Shape,
} from './geometry'
import { drawLive, drawStroke, strokeBox } from './ink'
import { importPdf, renderPdfPage } from './pdf'
import { byTool, drawImageObj, drawPaper, drawText, FONT, HL_ALPHA, imageNow, LINE_H, loadImage, renderPageFull, textHeight } from './render'
import { saveSettings } from './settings'
import { uid, type Bg, type Item, type Obj, type Page, type Settings, type Stroke, type TextObj, type ToolName } from './types'

/** キャンバス1枚あたりの画素数の上限(iPad のメモリを守る) */
const MAX_AREA = 5_000_000
const GAP = 14

interface PV {
  page: Page
  el: HTMLDivElement
  mounted: boolean
  scale: number
  token: number
  bg?: HTMLCanvasElement
  img?: HTMLCanvasElement
  hl?: HTMLCanvasElement
  ink?: HTMLCanvasElement
  dirty: number // ビットで再描画が必要な層を持つ
}
const L_BG = 1, L_IMG = 2, L_HL = 4, L_INK = 8, L_ALL = 15

interface Sel {
  pv: PV
  s: Set<string>
  o: Set<string>
  box: Box
}

type Act =
  | { kind: 'draw'; pv: PV; stroke: Stroke; pts: number[]; pred: number[]; straight: boolean; shape: Shape | null; ax: number; ay: number; timer: number }
  | { kind: 'erase'; pv: PV; bs: Stroke[]; lx: number; ly: number; cx: number; cy: number; changed: boolean }
  | { kind: 'lasso'; pv: PV; poly: number[] }
  | { kind: 'move' | 'scale'; pv: PV; bs: Stroke[]; bo: Obj[]; box0: Box; sx: number; sy: number; moved: boolean }
  | { kind: 'tap'; pv: PV; sx: number; sy: number }

interface Undo {
  page: Page
  bs: Stroke[]
  bo: Obj[]
  as: Stroke[]
  ao: Obj[]
}

export interface Snap {
  settings: Settings
  canUndo: boolean
  canRedo: boolean
  page: number
  count: number
  zoomPct: number
  readOnly: boolean
  sel: { x: number; y: number; w: number; h: number } | null
  hasClip: boolean
  pages: Page[]
  rev: number
  bookmark: boolean
}

let clipboard: { strokes: Stroke[]; objs: Obj[] } | null = null

import { tiltOf } from './geometry'

const stylusTouch = typeof Touch !== 'undefined' && 'touchType' in Touch.prototype

export class Editor {
  item: Item
  pages: Page[]
  settings: Settings
  readOnly = false
  zoom = 1
  fit = 1
  snap!: Snap
  revs = new Map<string, number>()

  private wrap: HTMLElement
  private scroller: HTMLDivElement
  private stack: HTMLDivElement
  private overlay: HTMLCanvasElement
  private sheet: HTMLDivElement
  private pvs: PV[] = []
  private io: IntersectionObserver
  private ro: ResizeObserver
  private act: Act | null = null
  private pid = -1
  private sel: Sel | null = null
  private undo: Undo[] = []
  private redo: Undo[] = []
  private revealed = new Set<string>()
  private editing: { pv: PV; obj: TextObj; isNew: boolean; ta: HTMLTextAreaElement } | null = null
  private listeners = new Set<() => void>()
  private dirtyPages = new Set<Page>()
  private saveTimer = 0
  private zoomTimer = 0
  private raf = 0
  private cur = 0
  private rev = 0
  private lastType = 'mouse'
  private manualTouch = false
  private pinch: { d: number; z: number; x: number; y: number } | null = null
  private pan: { x: number; y: number } | null = null
  private atFit = true
  /** 浮かせたペン(またはマウス)の位置。ペン先のプレビューに使う */
  private hover: { cx: number; cy: number } | null = null
  /** 指タップの判定用 */
  private tap: { t: number; n: number; x: number; y: number; moved: boolean } | null = null
  private lastTap = { t: 0, x: 0, y: 0 }
  private penAt = 0
  private disposed = false

  constructor(wrap: HTMLElement, item: Item, pages: Page[], settings: Settings) {
    this.wrap = wrap
    this.item = item
    this.pages = pages
    this.settings = settings
    wrap.innerHTML = ''
    this.scroller = el('div', 'ed-scroll')
    this.stack = el('div', 'ed-stack')
    this.overlay = el('canvas', 'ed-overlay')
    this.sheet = el('div', 'ed-redsheet')
    this.scroller.append(this.stack)
    wrap.append(this.scroller, this.sheet, this.overlay)

    this.io = new IntersectionObserver(
      (ents) => {
        for (const e of ents) {
          const pv = this.pvs.find((p) => p.el === e.target)
          if (!pv) continue
          if (e.isIntersecting) this.mount(pv)
          else this.unmount(pv)
        }
      },
      { root: this.scroller, rootMargin: '120% 0px' },
    )
    this.ro = new ResizeObserver(() => this.resize())
    this.ro.observe(wrap)

    const s = this.stack
    s.addEventListener('pointerdown', this.down)
    s.addEventListener('pointermove', this.move)
    s.addEventListener('pointerup', this.up)
    s.addEventListener('pointercancel', this.cancel)
    s.addEventListener('pointerleave', this.leave)
    s.addEventListener('click', this.click)
    s.addEventListener('contextmenu', (e) => e.preventDefault())
    window.addEventListener('pointerdown', this.noteType, true)
    this.scroller.addEventListener('touchstart', this.tstart, { passive: false })
    this.scroller.addEventListener('touchmove', this.tmove, { passive: false })
    this.scroller.addEventListener('touchend', this.tend)
    this.scroller.addEventListener('touchcancel', this.tend)
    this.scroller.addEventListener('wheel', this.wheel, { passive: false })
    this.scroller.addEventListener('scroll', this.onScroll, { passive: true })

    this.resize(true)
    this.build()
    this.applyTouchAction()
    this.emit()
    const last = Math.min(item.last ?? 0, pages.length - 1)
    if (last > 0) requestAnimationFrame(() => this.goToPage(last, false))
  }

  // ---------- 状態の通知 ----------
  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  getSnap = () => this.snap

  private emit() {
    this.snap = {
      settings: this.settings,
      canUndo: this.undo.length > 0,
      canRedo: this.redo.length > 0,
      page: this.cur,
      count: this.pages.length,
      zoomPct: Math.round((this.zoom / this.fit) * 100),
      readOnly: this.readOnly,
      sel: this.selRect(),
      hasClip: !!clipboard,
      pages: this.pages,
      rev: this.rev,
      bookmark: !!this.pages[this.cur]?.bookmark,
    }
    for (const l of this.listeners) l()
  }

  setSettings(fn: (s: Settings) => void) {
    const s: Settings = structuredClone(this.settings)
    fn(s)
    this.settings = s
    saveSettings(s)
    this.applyTouchAction()
    this.sheet.style.display = s.redSheet ? 'block' : 'none'
    this.emit()
  }

  setTool(t: ToolName) {
    this.finishEdit()
    if (t !== 'lasso') this.clearSel()
    this.setSettings((s) => {
      s.tool = t
      if (t === 'pen' || t === 'highlighter' || t === 'tape') s.lastWrite = t
    })
  }

  setReadOnly(v: boolean) {
    this.finishEdit()
    this.clearSel()
    this.readOnly = v
    this.applyTouchAction()
    this.emit()
  }

  private applyTouchAction() {
    const none = !this.readOnly && (this.settings.fingerDraw || this.manualTouch)
    this.scroller.style.touchAction = none ? 'none' : 'pan-x pan-y'
  }

  // ---------- レイアウト ----------
  private build() {
    const top = this.scroller.scrollTop
    this.io.disconnect()
    this.stack.innerHTML = ''
    const old = new Map(this.pvs.map((p) => [p.page.id, p]))
    this.pvs = this.pages.map((page) => {
      const d = el('div', 'page')
      d.style.setProperty('--w', String(page.w))
      d.style.setProperty('--h', String(page.h))
      const pv: PV = { page, el: d, mounted: false, scale: 0, token: (old.get(page.id)?.token ?? 0) + 1, dirty: 0 }
      this.stack.append(d)
      this.io.observe(d)
      return pv
    })
    const add = el('button', 'ed-addpage')
    add.textContent = '＋ ページを追加'
    add.addEventListener('click', () => this.addPage(this.pages.length - 1))
    this.stack.append(add)
    this.scroller.scrollTop = top
  }

  private resize(first = false) {
    const w = this.wrap.clientWidth, h = this.wrap.clientHeight
    if (!w || !h) return
    const dpr = window.devicePixelRatio || 1
    this.overlay.width = Math.round(w * dpr)
    this.overlay.height = Math.round(h * dpr)
    const pw = this.pages[0]?.w ?? 595
    this.fit = Math.max(0.1, ((this.scroller.clientWidth || w) - 30) / pw)
    if (first || this.atFit) {
      this.zoom = this.fit
      this.stack.style.setProperty('--z', String(this.zoom))
      this.rerenderSoon()
    }
    this.need()
    if (!first) this.emit()
  }

  private mount(pv: PV) {
    if (pv.mounted) return
    pv.mounted = true
    for (const k of ['bg', 'img', 'hl', 'ink'] as const) {
      const c = el('canvas', 'layer layer-' + k)
      pv[k] = c
      pv.el.append(c)
    }
    this.styleHl(pv)
    pv.dirty = L_ALL
    this.need()
  }

  private unmount(pv: PV) {
    if (!pv.mounted || this.editing?.pv === pv || this.act?.pv === pv) return
    pv.mounted = false
    pv.token++
    for (const k of ['bg', 'img', 'hl', 'ink'] as const) {
      const c = pv[k]
      if (c) {
        c.width = c.height = 0 // メモリをすぐ返す
        c.remove()
      }
      pv[k] = undefined
    }
  }

  private styleHl(pv: PV) {
    if (!pv.hl) return
    const dark = pv.page.bg.kind === 'paper' && pv.page.bg.color === 'dark'
    pv.hl.style.opacity = String(HL_ALPHA)
    pv.hl.style.mixBlendMode = dark ? 'normal' : 'multiply'
  }

  private scaleFor(page: Page) {
    const want = this.zoom * (window.devicePixelRatio || 1)
    return Math.min(want, Math.sqrt(MAX_AREA / (page.w * page.h)))
  }

  /** 層のキャンバスを用意して、ページ座標で描ける状態の ctx を返す。空の層は 1x1 にして節約する */
  private prep(pv: PV, c: HTMLCanvasElement, full: boolean): CanvasRenderingContext2D {
    const w = full ? Math.max(1, Math.round(pv.page.w * pv.scale)) : 1
    const h = full ? Math.max(1, Math.round(pv.page.h * pv.scale)) : 1
    if (c.width !== w || c.height !== h) {
      c.width = w
      c.height = h
    }
    const ctx = c.getContext('2d')!
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, w, h)
    ctx.setTransform(pv.scale, 0, 0, pv.scale, 0, 0)
    return ctx
  }

  private ctxOf(pv: PV, c: HTMLCanvasElement) {
    const ctx = c.getContext('2d')!
    ctx.setTransform(pv.scale, 0, 0, pv.scale, 0, 0)
    return ctx
  }

  private renderPv(pv: PV) {
    if (!pv.mounted) return
    const layers = pv.dirty
    pv.dirty = 0
    const sc = this.scaleFor(pv.page)
    const all = sc !== pv.scale ? L_ALL : layers
    pv.scale = sc
    const page = pv.page
    if (all & L_BG) {
      const ctx = this.prep(pv, pv.bg!, true)
      drawPaper(ctx, page)
      if (page.bg.kind === 'pdf') {
        const token = ++pv.token
        const alive = () => pv.mounted && pv.token === token
        renderPdfPage(page.bg.blob, page.bg.index, sc, alive).then(
          (pc) => {
            if (!pc || !alive() || !pv.bg) return
            const c2 = pv.bg.getContext('2d')!
            c2.setTransform(1, 0, 0, 1, 0, 0)
            c2.drawImage(pc, 0, 0, pv.bg.width, pv.bg.height)
            pc.width = pc.height = 0
          },
          () => {},
        )
      }
    }
    if (all & L_IMG) {
      const imgs = page.objs.filter((o) => o.type === 'image')
      const ctx = this.prep(pv, pv.img!, imgs.length > 0)
      for (const o of imgs) {
        if (o.type !== 'image') continue
        const im = imageNow(o.blob, () => {
          pv.dirty |= L_IMG
          this.need()
        })
        if (im) drawImageObj(ctx, o, im)
      }
    }
    if (all & L_HL) {
      const hl = byTool(page.strokes, 'highlighter')
      const ctx = this.prep(pv, pv.hl!, hl.length > 0)
      for (const s of hl) drawStroke(ctx, s)
    }
    if (all & L_INK) {
      const ctx = this.prep(pv, pv.ink!, true)
      for (const s of page.strokes) if (s.tool === 'pen') drawStroke(ctx, s)
      // 文字はテープの下に描く(テープで隠せるように)
      for (const o of page.objs) if (o.type === 'text' && o.id !== this.editing?.obj.id) drawText(ctx, o)
      for (const s of page.strokes) {
        if (s.tool !== 'tape') continue
        ctx.globalAlpha = this.revealed.has(s.id) ? 0.16 : 1
        drawStroke(ctx, s)
      }
      ctx.globalAlpha = 1
    }
  }

  private touch(pv: PV, layers: number) {
    pv.dirty |= layers
    this.need()
  }

  private need() {
    if (this.raf || this.disposed) return
    this.raf = requestAnimationFrame(() => {
      this.raf = 0
      for (const pv of this.pvs) if (pv.mounted && pv.dirty) this.renderPv(pv)
      this.drawOverlay()
    })
  }

  private rerenderSoon() {
    clearTimeout(this.zoomTimer)
    this.zoomTimer = window.setTimeout(() => {
      for (const pv of this.pvs) if (pv.mounted && this.scaleFor(pv.page) !== pv.scale) pv.dirty = L_ALL
      this.need()
    }, 160)
  }

  // ---------- ズームとスクロール ----------
  setZoom(z: number, cx?: number, cy?: number) {
    const r = this.scroller.getBoundingClientRect()
    z = Math.min(this.fit * 6, Math.max(this.fit * 0.3, z))
    const fx = (cx ?? r.left + r.width / 2) - r.left
    const fy = (cy ?? r.top + r.height / 2) - r.top
    const px = this.scroller.scrollLeft + fx, py = this.scroller.scrollTop + fy
    const k = z / this.zoom
    this.zoom = z
    this.atFit = Math.abs(z - this.fit) < 1e-6
    this.stack.style.setProperty('--z', String(z))
    this.scroller.scrollLeft = px * k - fx
    this.scroller.scrollTop = py * k - fy
    this.rerenderSoon()
    this.need()
    this.emit()
  }
  zoomBy(f: number) {
    this.setZoom(this.zoom * f)
  }
  zoomFit() {
    this.setZoom(this.fit)
  }

  private onScroll = () => {
    const mid = this.scroller.scrollTop + this.scroller.clientHeight * 0.4
    let i = 0
    for (let k = 0; k < this.pvs.length; k++) {
      if (this.pvs[k].el.offsetTop <= mid) i = k
      else break
    }
    this.need()
    if (i !== this.cur) {
      this.cur = i
      this.emit()
    } else if (this.sel) this.emit()
  }

  goToPage(i: number, smooth = true) {
    const pv = this.pvs[Math.max(0, Math.min(this.pvs.length - 1, i))]
    if (!pv) return
    this.scroller.scrollTo({ top: pv.el.offsetTop - GAP / 2, behavior: smooth ? 'smooth' : 'auto' })
  }

  private wheel = (e: WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    this.setZoom(this.zoom * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY)
  }

  // 2本指のピンチとパンは自前で処理する。ペンが触れている間はスクロールさせない
  private tstart = (e: TouchEvent) => {
    const ts = Array.from(e.touches)
    if (stylusTouch && ts.some((t) => (t as unknown as { touchType: string }).touchType === 'stylus')) {
      if (!this.readOnly && e.cancelable) e.preventDefault()
      this.tap = null
      this.penAt = performance.now()
      return
    }
    if (this.hover) this.leave()
    if (!this.tap || e.touches.length === e.changedTouches.length) this.tap = { t: performance.now(), n: ts.length, x: ts[0].clientX, y: ts[0].clientY, moved: false }
    else this.tap.n = Math.max(this.tap.n, ts.length)
    if (ts.length === 2) {
      if (e.cancelable) e.preventDefault()
      this.abortAct()
      this.pan = null
      this.pinch = {
        d: Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY) || 1,
        z: this.zoom,
        x: (ts[0].clientX + ts[1].clientX) / 2,
        y: (ts[0].clientY + ts[1].clientY) / 2,
      }
    } else if (ts.length === 1 && this.manualTouch && !this.settings.fingerDraw) {
      this.pan = { x: ts[0].clientX, y: ts[0].clientY }
    }
  }
  private tmove = (e: TouchEvent) => {
    const ts = Array.from(e.touches)
    if (stylusTouch && ts.some((t) => (t as unknown as { touchType: string }).touchType === 'stylus')) {
      if (!this.readOnly && e.cancelable) e.preventDefault()
      this.tap = null
      this.penAt = performance.now()
      return
    }
    if (this.tap && ts[0] && Math.hypot(ts[0].clientX - this.tap.x, ts[0].clientY - this.tap.y) > 12) this.tap.moved = true
    if (this.pinch && ts.length === 2) {
      if (e.cancelable) e.preventDefault()
      const d = Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY) || 1
      const x = (ts[0].clientX + ts[1].clientX) / 2, y = (ts[0].clientY + ts[1].clientY) / 2
      this.scroller.scrollLeft -= x - this.pinch.x
      this.scroller.scrollTop -= y - this.pinch.y
      this.pinch.x = x
      this.pinch.y = y
      this.setZoom((this.pinch.z * d) / this.pinch.d, x, y)
    } else if (this.pan && ts.length === 1) {
      if (e.cancelable) e.preventDefault()
      this.scroller.scrollLeft -= ts[0].clientX - this.pan.x
      this.scroller.scrollTop -= ts[0].clientY - this.pan.y
      this.pan = { x: ts[0].clientX, y: ts[0].clientY }
    }
  }
  private tend = (e: TouchEvent) => {
    if (e.touches.length < 2) this.pinch = null
    if (e.touches.length === 0) this.pan = null
    if (e.touches.length === 0 && this.tap) {
      const tp = this.tap
      this.tap = null
      if (e.type !== 'touchend' || tp.moved || performance.now() - tp.t > 320 || performance.now() - this.penAt < 500) return
      if (this.readOnly || this.editing || this.settings.fingerTaps === false) return
      if (tp.n === 2) this.doUndo()
      else if (tp.n === 3) this.doRedo()
      else if (tp.n === 1 && !this.settings.fingerDraw) {
        // 指のダブルタップ = Apple Pencil のダブルタップの代わり(ペン⇔消しゴム)
        const now = performance.now()
        const tool = this.settings.tool
        const dbl = now - this.lastTap.t < 340 && Math.hypot(tp.x - this.lastTap.x, tp.y - this.lastTap.y) < 40
        this.lastTap = dbl ? { t: 0, x: 0, y: 0 } : { t: now, x: tp.x, y: tp.y }
        if (dbl && tool !== 'text' && tool !== 'lasso') this.setTool(tool === 'eraser' ? this.settings.lastWrite : 'eraser')
      }
    }
  }
  private leave = () => {
    if (!this.hover) return
    this.hover = null
    this.need()
  }

  // ---------- 座標 ----------
  private hit(cx: number, cy: number): { pv: PV; x: number; y: number } | null {
    for (const pv of this.pvs) {
      if (!pv.mounted) continue
      const r = pv.el.getBoundingClientRect()
      if (cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom) return { pv, x: (cx - r.left) / this.zoom, y: (cy - r.top) / this.zoom }
    }
    return null
  }
  private toPage(pv: PV, cx: number, cy: number): [number, number] {
    const r = pv.el.getBoundingClientRect()
    return [(cx - r.left) / this.zoom, (cy - r.top) / this.zoom]
  }

  // ---------- 入力 ----------
  private noteType = (e: PointerEvent) => {
    this.lastType = e.pointerType
  }

  private down = (e: PointerEvent) => {
    const tg = e.target as HTMLElement
    if (tg instanceof HTMLTextAreaElement || tg.closest('.ed-addpage')) return
    if (this.readOnly || this.act || this.pinch) return
    const t = e.pointerType
    if (t === 'mouse' && e.button !== 0) return
    if (t === 'touch' && !this.settings.fingerDraw) return
    const h = this.hit(e.clientX, e.clientY)
    const tool = this.settings.tool
    if (this.editing) {
      this.finishEdit()
      if (tool === 'text') {
        e.preventDefault()
        return
      }
    }
    if (!h) {
      this.clearSel()
      return
    }
    e.preventDefault()
    try {
      this.stack.setPointerCapture(e.pointerId)
    } catch {
      /* 取れなくても続行 */
    }
    this.pid = e.pointerId
    const { pv, x, y } = h
    const s = this.settings
    if (tool === 'pen' || tool === 'highlighter' || tool === 'tape') {
      const set = s[tool]
      const stroke: Stroke = { id: uid(), tool, color: set.colors[set.ci], size: set.widths[set.wi], pts: [] }
      if (tool === 'pen') stroke.pen = s.pen.type
      const straight = (tool === 'highlighter' && s.highlighter.straight) || (tool === 'tape' && s.tape.straight)
      this.act = { kind: 'draw', pv, stroke, pts: [x, y, this.pressure(e)], pred: [], straight, shape: null, ax: e.clientX, ay: e.clientY, timer: 0 }
      this.armHold()
    } else if (tool === 'eraser') {
      this.act = { kind: 'erase', pv, bs: pv.page.strokes, lx: x, ly: y, cx: e.clientX, cy: e.clientY, changed: false }
      this.eraseSeg(x, y, x, y)
    } else if (tool === 'lasso') {
      const sel = this.sel
      if (sel && sel.pv === pv) {
        const pad = 12 / this.zoom
        const onHandle = Math.hypot(x - sel.box[2], y - sel.box[3]) < 16 / this.zoom
        if (onHandle || inBox(sel.box, x, y, pad / 2)) {
          this.act = { kind: onHandle ? 'scale' : 'move', pv, bs: pv.page.strokes, bo: pv.page.objs, box0: sel.box, sx: x, sy: y, moved: false }
          return
        }
      }
      this.clearSel()
      this.act = { kind: 'lasso', pv, poly: [x, y] }
    } else if (tool === 'text') {
      this.act = { kind: 'tap', pv, sx: e.clientX, sy: e.clientY }
    }
    this.need()
  }

  private pressure(e: PointerEvent) {
    if (e.pointerType !== 'pen' || e.pressure <= 0) return 0.5
    let p = e.pressure
    // 筆ペンは、ペンを寝かせるほど太くなる(Apple Pencil の傾き)
    if (this.settings.tool === 'pen' && this.settings.pen.type === 'brush') p = Math.min(1, p * (1 + 0.8 * tiltOf(e)))
    return Math.round(p * 1000) / 1000
  }

  private armHold() {
    const a = this.act
    if (a?.kind !== 'draw') return
    clearTimeout(a.timer)
    const set = this.settings
    const on = a.stroke.tool === 'pen' ? set.pen.hold : a.stroke.tool === 'highlighter' ? set.highlighter.hold : false
    if (!on || a.straight || a.shape) return
    a.timer = window.setTimeout(() => {
      if (this.act !== a || a.shape) return
      if (pathLength(a.pts) * this.zoom < 26) return
      const shape = recognizeShape(a.pts)
      if (shape) {
        a.shape = shape
        this.need()
      }
    }, 480)
  }

  private move = (e: PointerEvent) => {
    const a = this.act
    if (!a) {
      // 触れていないペン(浮かせた状態)やマウスの位置を覚えて、ペン先を先に見せる
      if (e.pointerType !== 'touch' && !this.readOnly && !this.pinch) {
        this.hover = { cx: e.clientX, cy: e.clientY }
        this.need()
      }
      return
    }
    if (e.pointerId !== this.pid) return
    this.hover = { cx: e.clientX, cy: e.clientY }
    e.preventDefault()
    const evs = e.getCoalescedEvents?.() ?? []
    const list = evs.length ? evs : [e]
    if (a.kind === 'draw') {
      for (const ev of list) {
        const [x, y] = this.toPage(a.pv, ev.clientX, ev.clientY)
        const n = a.pts.length
        if (Math.hypot(x - a.pts[n - 3], y - a.pts[n - 2]) < 0.12) continue
        if (ev.pointerType === 'pen' && ev.pressure === 0) continue
        a.pts.push(r2(x), r2(y), this.pressure(ev))
      }
      if (a.shape) {
        if (a.shape.kind === 'line') {
          const [x, y] = this.toPage(a.pv, e.clientX, e.clientY)
          a.shape.pts[3] = x
          a.shape.pts[4] = y
        }
      } else {
        a.pred = []
        if (!a.straight && e.pointerType === 'pen') {
          for (const ev of e.getPredictedEvents?.() ?? []) {
            const [x, y] = this.toPage(a.pv, ev.clientX, ev.clientY)
            a.pred.push(x, y, this.pressure(ev))
          }
        }
        if (Math.hypot(e.clientX - a.ax, e.clientY - a.ay) > 4) {
          a.ax = e.clientX
          a.ay = e.clientY
          this.armHold()
        }
      }
    } else if (a.kind === 'erase') {
      for (const ev of list) {
        const [x, y] = this.toPage(a.pv, ev.clientX, ev.clientY)
        this.eraseSeg(a.lx, a.ly, x, y)
        a.lx = x
        a.ly = y
      }
      a.cx = e.clientX
      a.cy = e.clientY
    } else if (a.kind === 'lasso') {
      for (const ev of list) a.poly.push(...this.toPage(a.pv, ev.clientX, ev.clientY))
    } else if (a.kind === 'move' || a.kind === 'scale') {
      const [x, y] = this.toPage(a.pv, e.clientX, e.clientY)
      const sel = this.sel!
      const b = a.box0
      let fn: (px: number, py: number) => [number, number]
      let k = 1
      if (a.kind === 'move') {
        const dx = x - a.sx, dy = y - a.sy
        if (!a.moved && Math.hypot(dx, dy) * this.zoom < 3) return
        fn = (px, py) => [px + dx, py + dy]
      } else {
        k = Math.max(0.05, Math.max((x - b[0]) / Math.max(1, b[2] - b[0]), (y - b[1]) / Math.max(1, b[3] - b[1])))
        fn = (px, py) => [b[0] + (px - b[0]) * k, b[1] + (py - b[1]) * k]
      }
      a.moved = true
      this.applyTf(sel, a.bs, a.bo, fn, k)
      const p0 = fn(b[0], b[1]), p1 = fn(b[2], b[3])
      sel.box = [p0[0], p0[1], p1[0], p1[1]]
      this.touch(a.pv, L_IMG | L_HL | L_INK)
      this.emit()
    }
    this.need()
  }

  private up = (e: PointerEvent) => {
    const a = this.act
    if (!a || e.pointerId !== this.pid) return
    this.act = null
    this.pid = -1
    if (e.pointerType === 'pen') {
      this.penAt = performance.now()
      this.hover = null // 浮かせた位置が分からない機種で、点が残らないようにする
    }
    if (a.kind === 'draw') {
      clearTimeout(a.timer)
      this.finishStroke(a)
    } else if (a.kind === 'erase') {
      if (a.changed) this.commit(a.pv, a.bs, a.pv.page.objs)
      if (this.settings.eraser.auto) this.setTool(this.settings.lastWrite)
    } else if (a.kind === 'lasso') {
      const b = boxOfPts(a.poly.flatMap((v, i) => (i % 2 ? [v, 0] : [v])))
      if (Math.hypot(b[2] - b[0], b[3] - b[1]) * this.zoom < 8) this.tapSelect(a.pv, a.poly[0], a.poly[1])
      else this.lassoSelect(a.pv, a.poly)
    } else if (a.kind === 'move' || a.kind === 'scale') {
      if (a.moved) this.commit(a.pv, a.bs, a.bo)
    } else if (a.kind === 'tap') {
      if (Math.hypot(e.clientX - a.sx, e.clientY - a.sy) < 8) {
        const [x, y] = this.toPage(a.pv, e.clientX, e.clientY)
        this.textAt(a.pv, x, y)
      }
    }
    this.need()
  }

  private cancel = (e: PointerEvent) => {
    if (e.pointerId !== this.pid) return
    // iPad 以外でペンがスクロールに奪われた場合は、以後スクロールを自前で処理する
    if (e.pointerType === 'pen' && !stylusTouch && !this.manualTouch) {
      this.manualTouch = true
      this.applyTouchAction()
    }
    this.abortAct()
  }

  private abortAct() {
    const a = this.act
    if (!a) return
    this.act = null
    this.pid = -1
    if (a.kind === 'draw') clearTimeout(a.timer)
    if (a.kind === 'erase' && a.changed) {
      a.pv.page.strokes = a.bs
      this.touch(a.pv, L_HL | L_INK)
    }
    if ((a.kind === 'move' || a.kind === 'scale') && a.moved) {
      a.pv.page.strokes = a.bs
      a.pv.page.objs = a.bo
      if (this.sel) this.sel.box = a.box0
      this.touch(a.pv, L_IMG | L_HL | L_INK)
    }
    this.need()
  }

  /** 指のタップ(と閲覧モードでのタップ)の処理 */
  private click = (e: MouseEvent) => {
    const touch = this.lastType === 'touch'
    if (!this.readOnly && !(touch && !this.settings.fingerDraw)) return
    const tg = e.target as HTMLElement
    if (tg instanceof HTMLTextAreaElement || tg.closest('.ed-addpage')) return
    const h = this.hit(e.clientX, e.clientY)
    if (!h) return
    if (this.toggleTape(h.pv, h.x, h.y)) return
    if (this.readOnly) return
    if (this.settings.tool === 'text') this.textAt(h.pv, h.x, h.y)
    else if (this.settings.tool === 'lasso') this.tapSelect(h.pv, h.x, h.y)
  }

  // ---------- 書く ----------
  private finishStroke(a: Extract<Act, { kind: 'draw' }>) {
    const pv = a.pv, page = pv.page
    const st = a.stroke
    if (a.shape) {
      st.poly = true
      st.pts = a.shape.pts.map(r2)
      if (st.tool === 'pen') st.pen = 'ball'
    } else if (a.straight) {
      const n = a.pts.length
      if (n < 6 || Math.hypot(a.pts[n - 3] - a.pts[0], a.pts[n - 2] - a.pts[1]) < 1.5) return
      st.poly = true
      st.pts = [a.pts[0], a.pts[1], 0.5, a.pts[n - 3], a.pts[n - 2], 0.5]
    } else {
      st.pts = a.pts
      // ぐしゃぐしゃ書きで消す(設定でオンのときだけ)
      if (st.tool === 'pen' && this.settings.pen.scribble && isScribble(st.pts)) {
        const b = boxOfPts(st.pts)
        const victims = page.strokes.filter((s) => {
          if (s.tool !== 'pen') return false
          let inN = 0
          for (let i = 0; i < s.pts.length; i += 3) if (inBox(b, s.pts[i], s.pts[i + 1])) inN++
          return inN >= s.pts.length / 3 / 2
        })
        if (victims.length) {
          const bs = page.strokes
          const kill = new Set(victims)
          page.strokes = bs.filter((s) => !kill.has(s))
          this.commit(pv, bs, page.objs)
          this.touch(pv, L_INK)
          return
        }
      }
    }
    const bs = page.strokes
    page.strokes = [...bs, st]
    this.commit(pv, bs, page.objs)
    if (!pv.mounted) return
    if (st.tool === 'highlighter') {
      if (pv.hl!.width <= 1) this.touch(pv, L_HL)
      else drawStroke(this.ctxOf(pv, pv.hl!), st)
    } else if (st.tool === 'pen' && (bs.some((s) => s.tool === 'tape') || page.objs.some((o) => o.type === 'text'))) {
      this.touch(pv, L_INK) // テープや文字より下に描く必要があるので描き直す
    } else drawStroke(this.ctxOf(pv, pv.ink!), st)
  }

  // ---------- 消す ----------
  private eraseSeg(x0: number, y0: number, x1: number, y1: number) {
    const a = this.act
    if (a?.kind !== 'erase') return
    const es = this.settings.eraser
    const r = es.sizes[es.si] / this.zoom
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (r * 0.5)))
    let strokes = a.pv.page.strokes
    let changed = false
    for (let k = 1; k <= steps; k++) {
      const cx = x0 + ((x1 - x0) * k) / steps, cy = y0 + ((y1 - y0) * k) / steps
      let next: Stroke[] | null = null
      for (let i = 0; i < strokes.length; i++) {
        const s = strokes[i]
        let res: Stroke[] | null = null // null = そのまま
        if (es.filter[s.tool] && inBox(strokeBox(s), cx, cy, r)) {
          const rr = r + s.size / 2
          if (es.mode === 'stroke') {
            if (strokeHit(s.pts, cx, cy, rr)) res = []
          } else {
            const parts = es.mode === 'precision' ? erasePrecise(s.pts, cx, cy, r + s.size * 0.3) : eraseStandard(s.pts, cx, cy, rr)
            if (parts) res = parts.map((pts) => ({ ...s, id: uid(), pts }))
          }
        }
        if (res) {
          next ??= strokes.slice(0, i)
          next.push(...res)
        } else next?.push(s)
      }
      if (next) {
        strokes = next
        changed = true
      }
    }
    if (changed) {
      a.pv.page.strokes = strokes
      a.changed = true
      this.touch(a.pv, L_HL | L_INK)
    }
  }

  // ---------- 選ぶ ----------
  private objBox(o: Obj): Box {
    return o.type === 'text' ? [o.x, o.y, o.x + o.w, o.y + textHeight(o)] : [o.x, o.y, o.x + o.w, o.y + o.h]
  }

  private setSel(pv: PV, s: Set<string>, o: Set<string>) {
    let box: Box | null = null
    for (const st of pv.page.strokes) if (s.has(st.id)) box = unionBox(box, strokeBox(st))
    for (const ob of pv.page.objs) if (o.has(ob.id)) box = unionBox(box, this.objBox(ob))
    this.sel = box ? { pv, s, o, box } : null
    this.need()
    this.emit()
  }

  clearSel() {
    if (!this.sel) return
    this.sel = null
    this.need()
    this.emit()
  }

  private lassoSelect(pv: PV, poly: number[]) {
    const s = new Set<string>(), o = new Set<string>()
    for (const st of pv.page.strokes) if (ptsTouchPoly(st.pts, poly)) s.add(st.id)
    for (const ob of pv.page.objs) {
      const b = this.objBox(ob)
      const pts = [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]]
      if (pts.some(([x, y]) => pointInPoly(x, y, poly))) o.add(ob.id)
    }
    this.setSel(pv, s, o)
  }

  private tapSelect(pv: PV, x: number, y: number) {
    if (this.toggleTape(pv, x, y)) return
    const page = pv.page
    for (let i = page.strokes.length - 1; i >= 0; i--) {
      const st = page.strokes[i]
      if (st.tool !== 'highlighter' && strokeHit(st.pts, x, y, st.size / 2 + 6 / this.zoom)) return this.setSel(pv, new Set([st.id]), new Set())
    }
    for (let i = page.objs.length - 1; i >= 0; i--) {
      if (inBox(this.objBox(page.objs[i]), x, y)) return this.setSel(pv, new Set(), new Set([page.objs[i].id]))
    }
    for (let i = page.strokes.length - 1; i >= 0; i--) {
      const st = page.strokes[i]
      if (strokeHit(st.pts, x, y, st.size / 2 + 4 / this.zoom)) return this.setSel(pv, new Set([st.id]), new Set())
    }
    this.clearSel()
  }

  private applyTf(sel: Sel, bs: Stroke[], bo: Obj[], fn: (x: number, y: number) => [number, number], k: number) {
    const page = sel.pv.page
    page.strokes = bs.map((s) => (sel.s.has(s.id) ? { ...s, pts: mapPts(s.pts, fn), size: s.size * k } : s))
    page.objs = bo.map((o) => {
      if (!sel.o.has(o.id)) return o
      const [x, y] = fn(o.x, o.y)
      return o.type === 'text' ? { ...o, x, y, w: o.w * k, size: o.size * k } : { ...o, x, y, w: o.w * k, h: o.h * k }
    })
  }

  private selRect() {
    const sel = this.sel
    if (!sel || !sel.pv.mounted) return null
    const r = sel.pv.el.getBoundingClientRect(), w = this.wrap.getBoundingClientRect()
    const z = this.zoom
    return { x: r.left - w.left + sel.box[0] * z, y: r.top - w.top + sel.box[1] * z, w: (sel.box[2] - sel.box[0]) * z, h: (sel.box[3] - sel.box[1]) * z }
  }

  deleteSel() {
    const sel = this.sel
    if (!sel) return
    const page = sel.pv.page, bs = page.strokes, bo = page.objs
    page.strokes = bs.filter((s) => !sel.s.has(s.id))
    page.objs = bo.filter((o) => !sel.o.has(o.id))
    this.sel = null
    this.commit(sel.pv, bs, bo)
    this.touch(sel.pv, L_IMG | L_HL | L_INK)
  }

  copySel() {
    const sel = this.sel
    if (!sel) return
    clipboard = {
      strokes: sel.pv.page.strokes.filter((s) => sel.s.has(s.id)),
      objs: sel.pv.page.objs.filter((o) => sel.o.has(o.id)),
    }
    this.emit()
  }
  cutSel() {
    this.copySel()
    this.deleteSel()
  }

  /** クリップボードの中身を今のページに貼る。same=true なら少しずらして複製 */
  paste(same = false) {
    if (!clipboard) return
    const pv = same && this.sel ? this.sel.pv : this.pvs[this.cur]
    if (!pv) return
    let box: Box | null = null
    for (const s of clipboard.strokes) box = unionBox(box, strokeBox(s))
    for (const o of clipboard.objs) box = unionBox(box, this.objBox(o))
    if (!box) return
    let dx = 12, dy = 12
    if (!same) {
      const r = pv.el.getBoundingClientRect(), w = this.wrap.getBoundingClientRect()
      const cx = Math.min(pv.page.w - 20, Math.max(20, (w.left + w.width / 2 - r.left) / this.zoom))
      const cy = Math.min(pv.page.h - 20, Math.max(20, (w.top + w.height / 2 - r.top) / this.zoom))
      dx = cx - (box[0] + box[2]) / 2
      dy = cy - (box[1] + box[3]) / 2
    }
    const fn = (x: number, y: number): [number, number] => [x + dx, y + dy]
    const ns = clipboard.strokes.map((s) => ({ ...s, id: uid(), pts: mapPts(s.pts, fn) }))
    const no = clipboard.objs.map((o) => ({ ...o, id: uid(), x: o.x + dx, y: o.y + dy }))
    const page = pv.page, bs = page.strokes, bo = page.objs
    page.strokes = [...bs, ...ns]
    page.objs = [...bo, ...no]
    this.commit(pv, bs, bo)
    this.touch(pv, L_IMG | L_HL | L_INK)
    if (this.settings.tool !== 'lasso') this.setTool('lasso')
    this.setSel(pv, new Set(ns.map((s) => s.id)), new Set(no.map((o) => o.id)))
  }
  duplicateSel() {
    if (!this.sel) return
    this.copySel()
    this.paste(true)
  }

  recolorSel(color: string) {
    const sel = this.sel
    if (!sel) return
    const page = sel.pv.page, bs = page.strokes, bo = page.objs
    page.strokes = bs.map((s) => (sel.s.has(s.id) ? { ...s, color } : s))
    page.objs = bo.map((o) => (sel.o.has(o.id) && o.type === 'text' ? { ...o, color } : o))
    this.commit(sel.pv, bs, bo)
    this.touch(sel.pv, L_HL | L_INK)
  }

  // ---------- テープ(暗記用の目隠し) ----------
  private toggleTape(pv: PV, x: number, y: number): boolean {
    for (let i = pv.page.strokes.length - 1; i >= 0; i--) {
      const s = pv.page.strokes[i]
      if (s.tool === 'tape' && strokeHit(s.pts, x, y, s.size / 2 + 3 / this.zoom)) {
        if (!this.revealed.delete(s.id)) this.revealed.add(s.id)
        this.touch(pv, L_INK)
        return true
      }
    }
    return false
  }
  setAllTape(open: boolean) {
    for (const pv of this.pvs) {
      for (const s of pv.page.strokes) if (s.tool === 'tape') open ? this.revealed.add(s.id) : this.revealed.delete(s.id)
      if (pv.mounted) pv.dirty |= L_INK
    }
    this.need()
  }
  removeTapeOnPage() {
    const pv = this.pvs[this.cur]
    if (!pv || !pv.page.strokes.some((s) => s.tool === 'tape')) return
    const bs = pv.page.strokes
    pv.page.strokes = bs.filter((s) => s.tool !== 'tape')
    this.commit(pv, bs, pv.page.objs)
    this.touch(pv, L_INK)
  }

  // ---------- テキスト ----------
  private textAt(pv: PV, x: number, y: number) {
    const page = pv.page
    for (let i = page.objs.length - 1; i >= 0; i--) {
      const o = page.objs[i]
      if (o.type === 'text' && inBox(this.objBox(o), x, y, 3)) return this.startEdit(pv, o, false)
    }
    const t = this.settings.text
    const w = Math.max(60, Math.min(280, page.w - x - 12))
    this.startEdit(pv, { id: uid(), type: 'text', x: r2(x), y: r2(y - t.size * 0.7), w, text: '', size: t.size, color: t.color }, true)
  }

  private startEdit(pv: PV, obj: TextObj, isNew: boolean) {
    this.finishEdit()
    this.clearSel()
    const ta = document.createElement('textarea')
    ta.className = 'ed-text'
    ta.value = obj.text
    ta.spellcheck = false
    ta.style.cssText = `left:calc(${obj.x} * var(--z) * 1px);top:calc(${obj.y} * var(--z) * 1px);width:calc(${obj.w} * var(--z) * 1px);font-size:calc(${obj.size} * var(--z) * 1px);color:${obj.color};font-family:${FONT};line-height:${LINE_H}`
    const grow = () => {
      ta.style.height = 'auto'
      ta.style.height = ta.scrollHeight + 'px'
    }
    ta.addEventListener('input', grow)
    ta.addEventListener('blur', () => setTimeout(() => this.editing?.ta === ta && this.finishEdit(), 0))
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') ta.blur()
      e.stopPropagation()
    })
    pv.el.append(ta)
    this.editing = { pv, obj, isNew, ta }
    this.touch(pv, L_INK)
    ta.focus()
    grow()
  }

  finishEdit() {
    const ed = this.editing
    if (!ed) return
    this.editing = null
    const text = ed.ta.value.replace(/\s+$/, '')
    ed.ta.remove()
    const page = ed.pv.page, bo = page.objs
    if (ed.isNew) {
      if (text) page.objs = [...bo, { ...ed.obj, text }]
    } else if (!text) page.objs = bo.filter((o) => o.id !== ed.obj.id)
    else if (text !== ed.obj.text) page.objs = bo.map((o) => (o.id === ed.obj.id ? { ...ed.obj, text } : o))
    if (page.objs !== bo) this.commit(ed.pv, page.strokes, bo)
    this.touch(ed.pv, L_INK)
  }

  // ---------- 画像 ----------
  async insertImage(file: Blob) {
    const pv = this.pvs[this.cur]
    if (!pv) return
    const id = uid()
    await putBlob({ id, type: file.type || 'image/png', buf: await file.arrayBuffer() })
    const img = await loadImage(id)
    const page = pv.page
    const w = Math.min(page.w * 0.6, img.naturalWidth * 0.75)
    const h = (w * img.naturalHeight) / img.naturalWidth
    const r = pv.el.getBoundingClientRect(), wr = this.wrap.getBoundingClientRect()
    const cy = Math.min(page.h - h / 2 - 10, Math.max(h / 2 + 10, (wr.top + wr.height / 2 - r.top) / this.zoom))
    const obj: Obj = { id: uid(), type: 'image', x: (page.w - w) / 2, y: cy - h / 2, w, h, blob: id }
    const bo = page.objs
    page.objs = [...bo, obj]
    this.commit(pv, page.strokes, bo)
    this.touch(pv, L_IMG)
    this.setTool('lasso')
    this.setSel(pv, new Set(), new Set([obj.id]))
  }

  // ---------- 取り消し・保存 ----------
  private commit(pv: PV, bs: Stroke[], bo: Obj[]) {
    const page = pv.page
    this.undo.push({ page, bs, bo, as: page.strokes, ao: page.objs })
    if (this.undo.length > 300) this.undo.shift()
    this.redo = []
    this.markDirty(page)
    this.emit()
  }

  private markDirty(page: Page) {
    this.revs.set(page.id, (this.revs.get(page.id) ?? 0) + 1)
    this.rev++
    this.dirtyPages.add(page)
    clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => void this.flush(), 500)
  }

  async flush() {
    clearTimeout(this.saveTimer)
    if (!this.dirtyPages.size) return
    const list = [...this.dirtyPages]
    this.dirtyPages.clear()
    await putPages(list)
    this.item.updatedAt = Date.now()
    await putItem(this.item)
  }

  private step(from: Undo[], to: Undo[], back: boolean) {
    this.finishEdit()
    const u = from.pop()
    if (!u) return
    to.push(u)
    u.page.strokes = back ? u.bs : u.as
    u.page.objs = back ? u.bo : u.ao
    this.sel = null
    const pv = this.pvs.find((p) => p.page === u.page)
    if (pv) this.touch(pv, L_IMG | L_HL | L_INK)
    this.markDirty(u.page)
    this.emit()
  }
  doUndo() {
    this.step(this.undo, this.redo, true)
  }
  doRedo() {
    this.step(this.redo, this.undo, false)
  }

  // ---------- ページ操作 ----------
  private async saveStructure() {
    this.item.pages = this.pages.map((p) => p.id)
    this.item.updatedAt = Date.now()
    await putItem(this.item)
  }

  private afterStructure(goto?: number) {
    this.clearSel()
    this.build()
    this.cur = Math.min(this.cur, this.pages.length - 1)
    this.rev++
    this.emit()
    if (goto !== undefined) requestAnimationFrame(() => this.goToPage(goto))
  }

  async addPage(after: number, bg?: Bg) {
    this.finishEdit()
    const src = this.pages[Math.max(0, Math.min(this.pages.length - 1, after))]
    const page: Page = {
      id: uid(), doc: this.item.id, w: src?.w ?? 595.28, h: src?.h ?? 841.89,
      bg: bg ?? (src?.bg.kind === 'paper' ? { ...src.bg } : { kind: 'paper', template: 'blank', color: 'white' }),
      strokes: [], objs: [],
    }
    await putPage(page)
    this.pages = [...this.pages.slice(0, after + 1), page, ...this.pages.slice(after + 1)]
    await this.saveStructure()
    this.afterStructure(after + 1)
  }

  async duplicatePage(i: number) {
    await this.flush()
    const src = this.pages[i]
    if (!src) return
    const page: Page = { ...structuredClone(src), id: uid(), bookmark: false }
    page.strokes = page.strokes.map((s) => ({ ...s, id: uid() }))
    page.objs = page.objs.map((o) => ({ ...o, id: uid() }))
    await putPage(page)
    this.pages = [...this.pages.slice(0, i + 1), page, ...this.pages.slice(i + 1)]
    await this.saveStructure()
    this.afterStructure(i + 1)
  }

  async deletePage(i: number) {
    this.finishEdit()
    const page = this.pages[i]
    if (!page) return
    this.dirtyPages.delete(page)
    this.undo = this.undo.filter((u) => u.page !== page)
    this.redo = this.redo.filter((u) => u.page !== page)
    this.pages = this.pages.filter((p) => p !== page)
    await delPage(page.id)
    if (!this.pages.length) {
      const blank: Page = { id: uid(), doc: this.item.id, w: page.w, h: page.h, bg: { kind: 'paper', template: 'blank', color: 'white' }, strokes: [], objs: [] }
      await putPage(blank)
      this.pages = [blank]
    }
    await this.saveStructure()
    this.afterStructure()
  }

  async movePage(i: number, to: number) {
    if (to < 0 || to >= this.pages.length || to === i) return
    const list = [...this.pages]
    const [p] = list.splice(i, 1)
    list.splice(to, 0, p)
    this.pages = list
    await this.saveStructure()
    this.afterStructure()
  }

  clearPage(i: number) {
    const pv = this.pvs[i]
    if (!pv || (!pv.page.strokes.length && !pv.page.objs.length)) return
    const bs = pv.page.strokes, bo = pv.page.objs
    pv.page.strokes = []
    pv.page.objs = []
    this.clearSel()
    this.commit(pv, bs, bo)
    this.touch(pv, L_IMG | L_HL | L_INK)
  }

  async setPaper(i: number, bg: Bg) {
    const pv = this.pvs[i]
    if (!pv || pv.page.bg.kind !== 'paper') return
    pv.page.bg = bg
    this.styleHl(pv)
    this.touch(pv, L_BG)
    this.markDirty(pv.page)
    this.emit()
  }

  toggleBookmark(i = this.cur) {
    const p = this.pages[i]
    if (!p) return
    p.bookmark = !p.bookmark
    this.markDirty(p)
    this.emit()
  }

  /** PDF を今のページの後ろに追加する */
  async appendPdf(buf: ArrayBuffer, onProgress?: (d: number, t: number) => void) {
    const res = await importPdf(buf, onProgress)
    const add: Page[] = res.pages.map((p, index) => ({
      id: uid(), doc: this.item.id, w: p.w, h: p.h, bg: { kind: 'pdf', blob: res.blob, index }, strokes: [], objs: [], text: p.text,
    }))
    await putPages(add)
    const at = this.cur + 1
    this.pages = [...this.pages.slice(0, at), ...add, ...this.pages.slice(at)]
    await this.saveStructure()
    this.afterStructure(at)
  }

  /** ノート内検索: PDF の文字と打ち込んだ文字から探す */
  search(q: string): { index: number; snippet: string }[] {
    const needle = q.trim().toLowerCase()
    if (!needle) return []
    const out: { index: number; snippet: string }[] = []
    this.pages.forEach((p, index) => {
      const text = [p.text ?? '', ...p.objs.map((o) => (o.type === 'text' ? o.text : ''))].join(' ')
      const at = text.toLowerCase().indexOf(needle)
      if (at >= 0) out.push({ index, snippet: text.slice(Math.max(0, at - 18), at + needle.length + 30).replace(/\s+/g, ' ') })
    })
    return out
  }

  // ---------- 重ね描き(書いている線・選択枠など) ----------
  private drawOverlay() {
    const c = this.overlay
    const ctx = c.getContext('2d')!
    const dpr = window.devicePixelRatio || 1
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, c.width, c.height)
    const wr = this.wrap.getBoundingClientRect()
    const toPage = (pv: PV) => {
      const r = pv.el.getBoundingClientRect()
      const z = this.zoom * dpr
      ctx.setTransform(z, 0, 0, z, (r.left - wr.left) * dpr, (r.top - wr.top) * dpr)
    }
    const a = this.act
    if (a?.kind === 'draw') {
      toPage(a.pv)
      // ページの外にはみ出して見えないよう切り抜く
      ctx.save()
      ctx.beginPath()
      ctx.rect(0, 0, a.pv.page.w, a.pv.page.h)
      ctx.clip()
      if (a.stroke.tool === 'highlighter') ctx.globalAlpha = HL_ALPHA
      if (a.shape) drawLive(ctx, { ...a.stroke, poly: true }, a.shape.pts, 0)
      else if (a.straight) {
        const n = a.pts.length
        drawLive(ctx, { ...a.stroke, poly: true }, [a.pts[0], a.pts[1], 0.5, a.pts[n - 3], a.pts[n - 2], 0.5], 0)
      } else drawLive(ctx, a.stroke, a.pred.length ? a.pts.concat(a.pred) : a.pts, this.settings.pen.stabilize)
      ctx.restore()
    } else if (a?.kind === 'erase') {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const es = this.settings.eraser
      ctx.beginPath()
      ctx.arc(a.cx - wr.left, a.cy - wr.top, es.sizes[es.si], 0, Math.PI * 2)
      ctx.fillStyle = 'rgba(120,130,150,.18)'
      ctx.fill()
      ctx.strokeStyle = 'rgba(90,100,120,.7)'
      ctx.lineWidth = 1
      ctx.stroke()
    } else if (a?.kind === 'lasso') {
      toPage(a.pv)
      ctx.beginPath()
      for (let i = 0; i < a.poly.length; i += 2) i ? ctx.lineTo(a.poly[i], a.poly[i + 1]) : ctx.moveTo(a.poly[i], a.poly[i + 1])
      ctx.closePath()
      ctx.fillStyle = 'rgba(47,111,237,.06)'
      ctx.fill()
      ctx.lineWidth = 1.4 / this.zoom
      ctx.setLineDash([5 / this.zoom, 4 / this.zoom])
      ctx.strokeStyle = '#2f6fed'
      ctx.stroke()
      ctx.setLineDash([])
    }
    const hv = this.hover
    const tool = this.settings.tool
    if (hv && !a && !this.readOnly && !this.editing && (tool === 'pen' || tool === 'highlighter' || tool === 'tape' || tool === 'eraser')) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const x = hv.cx - wr.left, y = hv.cy - wr.top
      ctx.beginPath()
      if (tool === 'eraser') {
        const es = this.settings.eraser
        ctx.arc(x, y, es.sizes[es.si], 0, Math.PI * 2)
        ctx.strokeStyle = 'rgba(90,100,120,.55)'
        ctx.lineWidth = 1
        ctx.stroke()
      } else if (this.hit(hv.cx, hv.cy)) {
        const set = this.settings[tool]
        ctx.arc(x, y, Math.max(1.2, (set.widths[set.wi] * this.zoom) / 2), 0, Math.PI * 2)
        ctx.globalAlpha = tool === 'highlighter' ? 0.35 : 0.55
        ctx.fillStyle = set.colors[set.ci]
        ctx.fill()
        ctx.globalAlpha = 1
      }
    }
    const sel = this.sel
    if (sel?.pv.mounted) {
      toPage(sel.pv)
      const [x0, y0, x1, y1] = sel.box
      const z = this.zoom
      ctx.lineWidth = 1.4 / z
      ctx.setLineDash([5 / z, 4 / z])
      ctx.strokeStyle = '#2f6fed'
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0)
      ctx.setLineDash([])
      ctx.beginPath()
      ctx.arc(x1, y1, 6.5 / z, 0, Math.PI * 2)
      ctx.fillStyle = '#fff'
      ctx.fill()
      ctx.lineWidth = 2 / z
      ctx.stroke()
    }
  }

  /** 表紙サムネイルを作って保存する */
  async saveThumb() {
    const first = this.pages[0]
    if (!first) return
    try {
      const c = await renderPageFull(first, 220 / first.w)
      this.item.thumb = c.toDataURL('image/jpeg', 0.72)
    } catch {
      /* サムネイルは無くてもよい */
    }
    this.item.last = this.cur
    await putItem(this.item)
  }

  async dispose() {
    if (this.disposed) return
    this.finishEdit()
    this.disposed = true
    cancelAnimationFrame(this.raf)
    clearTimeout(this.zoomTimer)
    this.io.disconnect()
    this.ro.disconnect()
    window.removeEventListener('pointerdown', this.noteType, true)
    // 画面の片付けは先に済ませる(次に開いたノートの表示を消さないため)。保存はその後で行う
    for (const pv of this.pvs) this.unmountForce(pv)
    this.scroller.remove()
    this.overlay.remove()
    this.sheet.remove()
    await this.flush()
    await this.saveThumb()
  }
  private unmountForce(pv: PV) {
    for (const k of ['bg', 'img', 'hl', 'ink'] as const) {
      const c = pv[k]
      if (c) c.width = c.height = 0
    }
  }
}

const r2 = (n: number) => Math.round(n * 100) / 100

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  e.className = cls
  return e
}
