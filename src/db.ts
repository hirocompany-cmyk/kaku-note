// 端末内データベース (IndexedDB)。ノート・ページ・添付ファイルを保存する。
import { openDB, type IDBPDatabase } from 'idb'
import type { BlobRec, Item, Page } from './types'

let dbp: Promise<IDBPDatabase> | null = null

function db() {
  if (!dbp) {
    dbp = openDB('kaku-note', 1, {
      upgrade(d) {
        d.createObjectStore('items', { keyPath: 'id' })
        const p = d.createObjectStore('pages', { keyPath: 'id' })
        p.createIndex('doc', 'doc')
        d.createObjectStore('blobs', { keyPath: 'id' })
      },
    })
    // ブラウザに「このデータを勝手に消さないで」と頼む
    navigator.storage?.persist?.().catch(() => {})
  }
  return dbp
}

export const allItems = async (): Promise<Item[]> => (await db()).getAll('items')
export const getItem = async (id: string): Promise<Item | undefined> => (await db()).get('items', id)
export const putItem = async (it: Item) => void (await (await db()).put('items', it))

export const getPage = async (id: string): Promise<Page | undefined> => (await db()).get('pages', id)
export const putPage = async (p: Page) => void (await (await db()).put('pages', p))
export const delPage = async (id: string) => void (await (await db()).delete('pages', id))
export const pagesOfDoc = async (doc: string): Promise<Page[]> => (await db()).getAllFromIndex('pages', 'doc', doc)
export const allPages = async (): Promise<Page[]> => (await db()).getAll('pages')

export const getBlob = async (id: string): Promise<BlobRec | undefined> => (await db()).get('blobs', id)
export const putBlob = async (b: BlobRec) => void (await (await db()).put('blobs', b))
export const allBlobs = async (): Promise<BlobRec[]> => (await db()).getAll('blobs')

export async function putPages(pages: Page[]) {
  const tx = (await db()).transaction('pages', 'readwrite')
  for (const p of pages) tx.store.put(p)
  await tx.done
}

/** ノートのページを並び順どおりに読み込む */
export async function loadDocPages(item: Item): Promise<Page[]> {
  const list = await pagesOfDoc(item.id)
  const map = new Map(list.map((p) => [p.id, p]))
  return (item.pages ?? []).map((id) => map.get(id)).filter((p): p is Page => !!p)
}

/** 項目を完全に削除する(フォルダなら中身ごと)。どこからも使われなくなった添付も消す */
export async function purgeItems(ids: string[]) {
  const d = await db()
  const items: Item[] = await d.getAll('items')
  const kill = new Set(ids)
  let grew = true
  while (grew) {
    grew = false
    for (const it of items) if (it.parent && kill.has(it.parent) && !kill.has(it.id)) (kill.add(it.id), (grew = true))
  }
  const tx = d.transaction(['items', 'pages'], 'readwrite')
  for (const id of kill) {
    tx.objectStore('items').delete(id)
    const keys = await tx.objectStore('pages').index('doc').getAllKeys(id)
    for (const k of keys) tx.objectStore('pages').delete(k)
  }
  await tx.done
  // 参照されていない添付ファイルを掃除する
  const used = new Set<string>()
  for (const p of (await d.getAll('pages')) as Page[]) {
    if (p.bg.kind === 'pdf') used.add(p.bg.blob)
    for (const o of p.objs) if (o.type === 'image') used.add(o.blob)
  }
  for (const k of (await d.getAllKeys('blobs')) as string[]) if (!used.has(k)) await d.delete('blobs', k)
}

export async function storageEstimate(): Promise<{ usage: number; persisted: boolean }> {
  const est = (await navigator.storage?.estimate?.()) ?? {}
  const persisted = (await navigator.storage?.persisted?.()) ?? false
  return { usage: est.usage ?? 0, persisted }
}
