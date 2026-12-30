// ノートやフォルダを作る・複製するなどの操作。
import { allItems, loadDocPages, putBlob, putItem, putPages } from './db'
import { importPdf } from './pdf'
import { renderPageFull } from './render'
import { MM, uid, type Item, type Page, type PaperColor, type Template } from './types'

export const SIZES: Record<string, [number, number]> = {
  A4: [210 * MM, 297 * MM],
  A5: [148 * MM, 210 * MM],
  B5: [182 * MM, 257 * MM],
  Letter: [612, 792],
}

export const FOLDER_COLORS = ['#2f6fed', '#12a3a3', '#2f9e44', '#f5a400', '#f2711c', '#d92c2c', '#c43fb5', '#7048e8', '#5c5f66']

export interface NewNote {
  name: string
  parent: string | null
  template: Template
  color: PaperColor
  size: keyof typeof SIZES
  landscape: boolean
}

async function thumbOf(page: Page): Promise<string | undefined> {
  try {
    return (await renderPageFull(page, 220 / page.w)).toDataURL('image/jpeg', 0.72)
  } catch {
    return undefined
  }
}

export async function createNotebook(n: NewNote): Promise<Item> {
  let [w, h] = SIZES[n.size]
  if (n.landscape) [w, h] = [h, w]
  const id = uid()
  const page: Page = { id: uid(), doc: id, w, h, bg: { kind: 'paper', template: n.template, color: n.color }, strokes: [], objs: [] }
  const now = Date.now()
  const item: Item = { id, kind: 'notebook', name: n.name || '無題のノート', parent: n.parent, createdAt: now, updatedAt: now, pages: [page.id], thumb: await thumbOf(page) }
  await putPages([page])
  await putItem(item)
  return item
}

export async function createFolder(name: string, parent: string | null): Promise<Item> {
  const now = Date.now()
  const item: Item = { id: uid(), kind: 'folder', name: name || '新規フォルダ', parent, color: FOLDER_COLORS[0], createdAt: now, updatedAt: now }
  await putItem(item)
  return item
}

/** PDF を新しいノートとして取り込む */
export async function createFromPdf(name: string, buf: ArrayBuffer, parent: string | null, onProgress?: (d: number, t: number) => void): Promise<Item> {
  const res = await importPdf(buf, onProgress)
  const id = uid()
  const pages: Page[] = res.pages.map((p, index) => ({
    id: uid(), doc: id, w: p.w, h: p.h, bg: { kind: 'pdf', blob: res.blob, index }, strokes: [], objs: [], text: p.text,
  }))
  const now = Date.now()
  const item: Item = { id, kind: 'notebook', name, parent, createdAt: now, updatedAt: now, pages: pages.map((p) => p.id) }
  await putPages(pages)
  item.thumb = await thumbOf(pages[0])
  await putItem(item)
  return item
}

/** 画像を1ページのノートとして取り込む */
export async function createFromImage(name: string, file: Blob, parent: string | null): Promise<Item> {
  const blob = uid()
  await putBlob({ id: blob, type: file.type || 'image/png', buf: await file.arrayBuffer() })
  const [w, h] = SIZES.A4
  const id = uid()
  const bmp = await createImageBitmap(file)
  const k = Math.min((w - 40) / bmp.width, (h - 40) / bmp.height)
  const iw = bmp.width * k, ih = bmp.height * k
  const page: Page = {
    id: uid(), doc: id, w, h, bg: { kind: 'paper', template: 'blank', color: 'white' }, strokes: [],
    objs: [{ id: uid(), type: 'image', x: (w - iw) / 2, y: 20, w: iw, h: ih, blob }],
  }
  const now = Date.now()
  const item: Item = { id, kind: 'notebook', name, parent, createdAt: now, updatedAt: now, pages: [page.id] }
  await putPages([page])
  item.thumb = await thumbOf(page)
  await putItem(item)
  return item
}

export async function duplicateNotebook(src: Item): Promise<Item> {
  const pages = await loadDocPages(src)
  const id = uid()
  const copy: Page[] = pages.map((p) => ({ ...structuredClone(p), id: uid(), doc: id }))
  const now = Date.now()
  const item: Item = { ...src, id, name: src.name + ' のコピー', createdAt: now, updatedAt: now, pages: copy.map((p) => p.id), favorite: false, trashedAt: undefined }
  await putPages(copy)
  await putItem(item)
  return item
}

/** id の子孫をすべて集める(フォルダの移動先チェックや、ゴミ箱の中身判定に使う) */
export function descendants(items: Item[], id: string): Set<string> {
  const out = new Set<string>([id])
  let grew = true
  while (grew) {
    grew = false
    for (const it of items) if (it.parent && out.has(it.parent) && !out.has(it.id)) (out.add(it.id), (grew = true))
  }
  return out
}

export async function pathOf(id: string | null): Promise<Item[]> {
  const items = await allItems()
  const map = new Map(items.map((i) => [i.id, i]))
  const out: Item[] = []
  let cur = id ? map.get(id) : undefined
  while (cur) {
    out.unshift(cur)
    cur = cur.parent ? map.get(cur.parent) : undefined
  }
  return out
}
