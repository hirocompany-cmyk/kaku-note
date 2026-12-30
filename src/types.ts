// データの形。座標の単位はすべて PDF と同じ「ポイント」(1/72 インチ)。

export type PenType = 'ball' | 'fountain' | 'brush'
export type StrokeTool = 'pen' | 'highlighter' | 'tape'

export interface Stroke {
  id: string
  tool: StrokeTool
  pen?: PenType
  color: string
  /** 線の太さ (pt) */
  size: number
  /** x, y, 筆圧 の3つ組を平らに並べた配列 */
  pts: number[]
  /** true なら点を直線で結ぶ(図形・直線)。false なら手書きとして滑らかに描く */
  poly?: boolean
}

export interface TextObj {
  id: string
  type: 'text'
  x: number
  y: number
  w: number
  text: string
  size: number
  color: string
}

export interface ImageObj {
  id: string
  type: 'image'
  x: number
  y: number
  w: number
  h: number
  blob: string
}

export type Obj = TextObj | ImageObj

export type Template = 'blank' | 'ruled' | 'grid' | 'dots' | 'cornell'
export type PaperColor = 'white' | 'yellow' | 'dark'

export type Bg =
  | { kind: 'paper'; template: Template; color: PaperColor }
  | { kind: 'pdf'; blob: string; index: number }

export interface Page {
  id: string
  doc: string
  w: number
  h: number
  bg: Bg
  strokes: Stroke[]
  objs: Obj[]
  bookmark?: boolean
  /** PDF ページから抜き出した文字(検索用) */
  text?: string
}

export interface Item {
  id: string
  kind: 'folder' | 'notebook'
  name: string
  parent: string | null
  color?: string
  createdAt: number
  updatedAt: number
  trashedAt?: number
  favorite?: boolean
  /** ノートのページ ID を並び順で持つ */
  pages?: string[]
  /** 最後に開いていたページ番号 */
  last?: number
  /** 表紙サムネイル(data URL) */
  thumb?: string
}

export interface BlobRec {
  id: string
  type: string
  buf: ArrayBuffer
}

export type ToolName = 'pen' | 'highlighter' | 'eraser' | 'lasso' | 'text' | 'tape'
export type EraserMode = 'precision' | 'standard' | 'stroke'

export interface SlotSet {
  widths: number[]
  wi: number
  colors: string[]
  ci: number
}

export interface Settings {
  tool: ToolName
  lastWrite: 'pen' | 'highlighter' | 'tape'
  pen: SlotSet & { type: PenType; hold: boolean; stabilize: number; scribble: boolean }
  highlighter: SlotSet & { straight: boolean; hold: boolean }
  tape: SlotSet & { straight: boolean }
  eraser: { mode: EraserMode; sizes: number[]; si: number; auto: boolean; filter: Record<StrokeTool, boolean> }
  text: { size: number; color: string }
  fingerDraw: boolean
  /** 指のタップ操作(2本指=取り消し、3本指=やり直し、ダブルタップ=ペン⇔消しゴム) */
  fingerTaps: boolean
  redSheet: boolean
}

export const MM = 72 / 25.4

export const uid = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Date.now().toString(36) + Math.random().toString(36).slice(2, 12)
