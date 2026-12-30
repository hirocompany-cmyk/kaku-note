// PDF の読み込みと表示 (pdf.js)。元の PDF は書き換えず、背景として描くだけ。
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { getBlob, putBlob } from './db'
import { uid } from './types'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const assets = new URL('pdfjs/', document.baseURI).href
const docs = new Map<string, Promise<PDFDocumentProxy>>()

function open(data: Uint8Array) {
  return pdfjs.getDocument({
    data,
    cMapUrl: assets + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: assets + 'standard_fonts/',
    wasmUrl: assets + 'wasm/',
    iccUrl: assets + 'iccs/',
  }).promise as Promise<PDFDocumentProxy>
}

export function getPdf(blobId: string): Promise<PDFDocumentProxy> {
  let p = docs.get(blobId)
  if (!p) {
    p = getBlob(blobId).then((b) => {
      if (!b) throw new Error('PDF が見つかりません')
      // pdf.js は渡したバッファを持っていくので、コピーを渡す
      return open(new Uint8Array(b.buf.slice(0)))
    })
    p.catch(() => docs.delete(blobId))
    docs.set(blobId, p)
  }
  return p
}

// 描画は1つずつ順番に行う(同時に走らせると iPad で重くなる)
let queue: Promise<unknown> = Promise.resolve()

/** PDF の1ページを、指定の倍率で新しいキャンバスに描いて返す */
export function renderPdfPage(blobId: string, index: number, scale: number, alive: () => boolean = () => true): Promise<HTMLCanvasElement | null> {
  const job = queue.then(async () => {
    if (!alive()) return null
    const pdf = await getPdf(blobId)
    const page = await pdf.getPage(index + 1)
    const viewport = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.floor(viewport.width))
    canvas.height = Math.max(1, Math.floor(viewport.height))
    await page.render({ canvas, viewport }).promise
    return canvas
  })
  queue = job.catch(() => {})
  return job
}

export interface ImportedPdf {
  blob: string
  pages: { w: number; h: number; text: string }[]
}

/** PDF を保存し、各ページの大きさと文字(検索用)を取り出す */
export async function importPdf(buf: ArrayBuffer, onProgress?: (done: number, total: number) => void): Promise<ImportedPdf> {
  const blob = uid()
  await putBlob({ id: blob, type: 'application/pdf', buf })
  const pdf = await getPdf(blob)
  const pages: ImportedPdf['pages'] = []
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i)
    const vp = page.getViewport({ scale: 1 })
    let text = ''
    try {
      const tc = await page.getTextContent()
      text = tc.items.map((it) => ('str' in it ? it.str : '')).join(' ').replace(/\s+/g, ' ').trim()
    } catch {
      /* 文字が取れないページは検索対象外にするだけ */
    }
    pages.push({ w: vp.width, h: vp.height, text })
    onProgress?.(i, pdf.numPages)
  }
  return { blob, pages }
}
