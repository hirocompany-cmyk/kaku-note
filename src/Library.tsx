// ライブラリ画面: フォルダとノートの一覧・作成・整理・検索・バックアップ。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { allItems, allPages, loadDocPages, purgeItems, putItem, storageEstimate } from './db'
import { createFolder, createFromImage, createFromPdf, createNotebook, descendants, duplicateNotebook, FOLDER_COLORS, SIZES, type NewNote } from './docs'
import { exportPdf, makeBackup, restoreBackup, safeName, saveFile } from './exporter'
import { PAPER, TEMPLATE_NAMES } from './render'
import type { Item, PaperColor, Template } from './types'
import { ask, Icon, MenuItem, Modal, Popover, toast, usePop, withBusy } from './ui'

type View = 'docs' | 'fav' | 'trash'
type Sort = 'updated' | 'name' | 'created'

const fmtDate = (t: number) => {
  const d = new Date(t)
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
}
const fmtSize = (n: number) => (n > 1e9 ? (n / 1e9).toFixed(1) + ' GB' : (n / 1e6).toFixed(1) + ' MB')

export function Library({ folder, onFolder, onOpen }: { folder: string | null; onFolder: (id: string | null) => void; onOpen: (id: string, page?: number) => void }) {
  const [items, setItems] = useState<Item[]>([])
  const [view, setView] = useState<View>('docs')
  const [sort, setSort] = useState<Sort>(() => (localStorage.getItem('kaku.sort') as Sort) || 'updated')
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<{ item: Item; page: number; snippet: string }[]>([])
  const [newNote, setNewNote] = useState(false)
  const [moving, setMoving] = useState<Item | null>(null)
  const [menuItem, setMenuItem] = useState<Item | null>(null)
  const [usage, setUsage] = useState<{ usage: number; persisted: boolean } | null>(null)
  const { pop, open, close } = usePop()
  const fileRef = useRef<HTMLInputElement>(null)
  const zipRef = useRef<HTMLInputElement>(null)

  const reload = useCallback(async () => {
    setItems(await allItems())
    setUsage(await storageEstimate())
  }, [])
  useEffect(() => void reload(), [reload])
  useEffect(() => {
    localStorage.setItem('kaku.sort', sort)
  }, [sort])

  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  // 親フォルダがゴミ箱にあるものも「ゴミ箱の中」として扱う
  const inTrash = useCallback(
    (it: Item): boolean => {
      let cur: Item | undefined = it
      while (cur) {
        if (cur.trashedAt) return true
        cur = cur.parent ? byId.get(cur.parent) : undefined
      }
      return false
    },
    [byId],
  )
  const cur = folder ? byId.get(folder) : undefined
  const crumbs = useMemo(() => {
    const out: Item[] = []
    let c = cur
    while (c) {
      out.unshift(c)
      c = c.parent ? byId.get(c.parent) : undefined
    }
    return out
  }, [cur, byId])

  const list = useMemo(() => {
    let l: Item[]
    const needle = q.trim().toLowerCase()
    if (view === 'trash') l = items.filter((i) => i.trashedAt)
    else if (needle) l = items.filter((i) => !inTrash(i) && i.name.toLowerCase().includes(needle))
    else if (view === 'fav') l = items.filter((i) => i.favorite && !inTrash(i))
    else l = items.filter((i) => (i.parent ?? null) === (cur ? cur.id : null) && !inTrash(i))
    const cmp = sort === 'name' ? (a: Item, b: Item) => a.name.localeCompare(b.name, 'ja') : sort === 'created' ? (a: Item, b: Item) => b.createdAt - a.createdAt : (a: Item, b: Item) => b.updatedAt - a.updatedAt
    return [...l].sort((a, b) => (a.kind === b.kind ? cmp(a, b) : a.kind === 'folder' ? -1 : 1))
  }, [items, view, q, cur, sort, inTrash])

  // 中身(PDF の文字と打ち込んだ文字)の検索
  useEffect(() => {
    const needle = q.trim().toLowerCase()
    if (needle.length < 2) return setHits([])
    let stop = false
    const t = setTimeout(async () => {
      const pages = await allPages()
      if (stop) return
      const out: typeof hits = []
      for (const p of pages) {
        const item = byId.get(p.doc)
        if (!item || inTrash(item)) continue
        const text = [p.text ?? '', ...p.objs.map((o) => (o.type === 'text' ? o.text : ''))].join(' ')
        const at = text.toLowerCase().indexOf(needle)
        if (at < 0) continue
        out.push({ item, page: (item.pages ?? []).indexOf(p.id), snippet: text.slice(Math.max(0, at - 20), at + needle.length + 40).replace(/\s+/g, ' ') })
        if (out.length >= 60) break
      }
      setHits(out.filter((h) => h.page >= 0).sort((a, b) => a.item.name.localeCompare(b.item.name, 'ja') || a.page - b.page))
    }, 250)
    return () => {
      stop = true
      clearTimeout(t)
    }
  }, [q, byId, inTrash])

  const update = async (it: Item, patch: Partial<Item>) => {
    await putItem({ ...it, ...patch })
    await reload()
  }

  const importFiles = async (files: FileList | null) => {
    if (!files?.length) return
    for (const f of Array.from(files)) {
      const name = f.name.replace(/\.[^.]+$/, '')
      if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
        await withBusy(`「${name}」を読み込み中…`, async (set) => {
          await createFromPdf(name, await f.arrayBuffer(), cur?.id ?? null, (d, t) => set(`「${name}」を読み込み中… ${d}/${t} ページ`))
        })
      } else if (f.type.startsWith('image/')) {
        await withBusy('画像を読み込み中…', () => createFromImage(name, f, cur?.id ?? null))
      } else toast(`「${f.name}」は対応していない形式です(PDF と画像に対応)`)
    }
    await reload()
  }

  const backup = () =>
    withBusy('バックアップを作成中…', async () => {
      const zip = await makeBackup()
      const d = new Date()
      await saveFile(zip, `kaku-note-backup-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.zip`, 'application/zip')
      localStorage.setItem('kaku.lastBackup', String(Date.now()))
    })

  const restore = async (files: FileList | null) => {
    const f = files?.[0]
    if (!f) return
    const res = await withBusy('バックアップを復元中…', async () => restoreBackup(await f.arrayBuffer()))
    if (res) toast(`復元しました(項目 ${res.items} 件・ページ ${res.pages} 枚)`)
    await reload()
  }

  const exportItem = (it: Item) =>
    withBusy('PDF を作成中…', async (set) => {
      const pages = await loadDocPages(it)
      const pdf = await exportPdf(pages, (d, t) => set(`PDF を作成中… ${d}/${t} ページ`))
      await saveFile(pdf, safeName(it.name) + '.pdf', 'application/pdf')
    })

  const lastBackup = Number(localStorage.getItem('kaku.lastBackup') || 0)
  const backupStale = items.length > 0 && Date.now() - lastBackup > 7 * 864e5

  return (
    <div className="lib">
      <aside className="lib-side">
        <div className="brand">
          <img src="./icon-192.png" alt="" />
          かくノート
        </div>
        <nav>
          <button className={view === 'docs' ? 'on' : ''} onClick={() => (setView('docs'), onFolder(null))}><Icon n="home" size={20} />書類</button>
          <button className={view === 'fav' ? 'on' : ''} onClick={() => setView('fav')}><Icon n="star" size={20} />お気に入り</button>
          <button className={view === 'trash' ? 'on' : ''} onClick={() => setView('trash')}><Icon n="trash" size={20} />ゴミ箱</button>
        </nav>
        <div className="lib-side-foot">
          <button className={'btn block' + (backupStale ? ' warn' : '')} onClick={backup}><Icon n="export" size={18} />バックアップを保存</button>
          <button className="btn block" onClick={() => zipRef.current?.click()}><Icon n="import" size={18} />バックアップから復元</button>
          <p className="tiny">
            {lastBackup ? `前回のバックアップ: ${fmtDate(lastBackup)}` : 'まだバックアップがありません'}
            {usage && <><br />使用量: {fmtSize(usage.usage)}{usage.persisted ? '・保護済み' : ''}</>}
          </p>
        </div>
      </aside>

      <main className="lib-main">
        <header className="lib-head">
          <div className="crumbs">
            {view === 'docs' ? (
              <>
                <button onClick={() => onFolder(null)} className={!cur ? 'cur' : ''}>書類</button>
                {crumbs.map((c) => (
                  <span key={c.id}> / <button onClick={() => onFolder(c.id)} className={c.id === cur?.id ? 'cur' : ''}>{c.name}</button></span>
                ))}
              </>
            ) : (
              <button className="cur">{view === 'fav' ? 'お気に入り' : 'ゴミ箱'}</button>
            )}
          </div>
          <div className="lib-tools">
            <label className="search">
              <Icon n="search" size={18} />
              <input placeholder="検索" value={q} onChange={(e) => setQ(e.target.value)} />
              {q && <button onClick={() => setQ('')} aria-label="消去"><Icon n="x" size={16} /></button>}
            </label>
            <select className="select" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="並び順">
              <option value="updated">更新日順</option>
              <option value="created">作成日順</option>
              <option value="name">名前順</option>
            </select>
            {view === 'trash' ? (
              <button className="btn danger" disabled={!list.length} onClick={async () => {
                if (await ask.confirm('ゴミ箱を空にしますか?', `${list.length} 件を完全に削除します。元に戻せません。`, '完全に削除', true)) {
                  await purgeItems(list.map((i) => i.id))
                  await reload()
                }
              }}>ゴミ箱を空にする</button>
            ) : (
              <button className="btn primary" onClick={(e) => open('new', e.currentTarget)}><Icon n="plus" size={18} />新規</button>
            )}
          </div>
        </header>

        <div className="lib-body" onDragOver={(e) => e.preventDefault()} onDrop={(e) => (e.preventDefault(), void importFiles(e.dataTransfer.files))}>
          {list.length === 0 && hits.length === 0 && (
            <div className="empty">
              {q ? '見つかりませんでした' : view === 'trash' ? 'ゴミ箱は空です' : view === 'fav' ? 'お気に入りはまだありません' : (
                <>
                  <p>ここにはまだ何もありません</p>
                  <p className="muted">右上の「新規」からノートを作るか、PDF を読み込んでください。PDF はこの画面へのドラッグでも読み込めます。</p>
                </>
              )}
            </div>
          )}
          <div className="grid">
            {list.map((it) => (
              <div key={it.id} className={'card ' + it.kind}>
                <button className="card-main" onClick={() => {
                  if (view === 'trash') return setMenuItem(it), open('item', document.getElementById('m-' + it.id)!)
                  if (it.kind === 'folder') (setView('docs'), setQ(''), onFolder(it.id))
                  else onOpen(it.id)
                }}>
                  {it.kind === 'folder' ? (
                    <div className="folder-art" style={{ color: it.color ?? FOLDER_COLORS[0] }}><Icon n="folder" size={76} fill /></div>
                  ) : (
                    <div className="cover">{it.thumb ? <img src={it.thumb} alt="" draggable={false} /> : <div className="cover-blank" />}</div>
                  )}
                </button>
                <div className="card-meta">
                  <div className="card-name" title={it.name}>{it.favorite && <span className="fav"><Icon n="star" size={13} fill /></span>}{it.name}</div>
                  <div className="card-sub">
                    <span>{it.kind === 'folder' ? `${items.filter((c) => c.parent === it.id && !c.trashedAt).length} 項目` : `${it.pages?.length ?? 0} ページ・${fmtDate(it.updatedAt)}`}</span>
                    <button id={'m-' + it.id} className="icon-btn sm" aria-label="メニュー" onClick={(e) => (setMenuItem(it), open('item', e.currentTarget))}><Icon n="more" size={18} /></button>
                  </div>
                </div>
              </div>
            ))}
          </div>
          {hits.length > 0 && (
            <section className="hits">
              <h3>ノートの中身に一致</h3>
              {hits.map((h, i) => (
                <button key={i} className="hit" onClick={() => onOpen(h.item.id, h.page)}>
                  <b>{h.item.name}</b><span className="muted"> — {h.page + 1} ページ</span>
                  <div className="snippet">…{h.snippet}…</div>
                </button>
              ))}
            </section>
          )}
        </div>
      </main>

      <input ref={fileRef} type="file" accept="application/pdf,image/*" multiple hidden onChange={(e) => (void importFiles(e.target.files), (e.target.value = ''))} />
      <input ref={zipRef} type="file" accept=".zip,application/zip" hidden onChange={(e) => (void restore(e.target.files), (e.target.value = ''))} />

      {pop?.key === 'new' && (
        <Popover rect={pop.rect} onClose={close} width={230}>
          <MenuItem icon="note" label="ノート" onClick={() => (close(), setNewNote(true))} />
          <MenuItem icon="folder" label="フォルダ" onClick={async () => {
            close()
            const name = await ask.text('フォルダの名前', '新規フォルダ')
            if (name) (await createFolder(name, cur?.id ?? null), await reload())
          }} />
          <MenuItem icon="import" label="PDF・画像を読み込む" onClick={() => (close(), fileRef.current?.click())} />
        </Popover>
      )}

      {pop?.key === 'item' && menuItem && (
        <Popover rect={pop.rect} onClose={close} width={230}>
          {menuItem.trashedAt ? (
            <>
              <MenuItem icon="undo" label="元に戻す" onClick={() => (close(), void update(menuItem, { trashedAt: undefined }))} />
              <MenuItem icon="trash" danger label="完全に削除" onClick={async () => {
                close()
                if (await ask.confirm(`「${menuItem.name}」を完全に削除しますか?`, '元に戻せません。', '完全に削除', true)) (await purgeItems([menuItem.id]), await reload())
              }} />
            </>
          ) : (
            <>
              <MenuItem icon="pen" label="名前を変更" onClick={async () => {
                close()
                const name = await ask.text('名前を変更', menuItem.name)
                if (name) await update(menuItem, { name })
              }} />
              <MenuItem icon="star" label={menuItem.favorite ? 'お気に入りから外す' : 'お気に入りに追加'} onClick={() => (close(), void update(menuItem, { favorite: !menuItem.favorite }))} />
              <MenuItem icon="folder" label="移動" onClick={() => (close(), setMoving(menuItem))} />
              {menuItem.kind === 'notebook' && <MenuItem icon="copy" label="複製" onClick={async () => (close(), await withBusy('複製中…', () => duplicateNotebook(menuItem)), await reload())} />}
              {menuItem.kind === 'notebook' && <MenuItem icon="export" label="PDF で書き出す" onClick={() => (close(), void exportItem(menuItem))} />}
              {menuItem.kind === 'folder' && (
                <div className="swatches">
                  {FOLDER_COLORS.map((c) => (
                    <button key={c} className={'swatch' + (menuItem.color === c ? ' on' : '')} style={{ background: c }} aria-label="色" onClick={() => (close(), void update(menuItem, { color: c }))} />
                  ))}
                </div>
              )}
              <MenuItem icon="trash" danger label="ゴミ箱に入れる" onClick={() => (close(), void update(menuItem, { trashedAt: Date.now() }))} />
            </>
          )}
        </Popover>
      )}

      {newNote && <NewNoteDialog parent={cur?.id ?? null} onClose={() => setNewNote(false)} onDone={(it) => (setNewNote(false), onOpen(it.id))} />}
      {moving && <MoveDialog items={items} item={moving} onClose={() => setMoving(null)} onPick={async (parent) => (setMoving(null), await update(moving, { parent }))} />}
    </div>
  )
}

function NewNoteDialog({ parent, onClose, onDone }: { parent: string | null; onClose: () => void; onDone: (it: Item) => void }) {
  const saved = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem('kaku.newNote') ?? '{}') as Partial<NewNote>
    } catch {
      return {}
    }
  }, [])
  const [n, setN] = useState<NewNote>({ name: '', parent, template: saved.template ?? 'grid', color: saved.color ?? 'white', size: saved.size ?? 'A4', landscape: saved.landscape ?? false })
  const set = (p: Partial<NewNote>) => setN((o) => ({ ...o, ...p }))
  const create = async () => {
    localStorage.setItem('kaku.newNote', JSON.stringify({ template: n.template, color: n.color, size: n.size, landscape: n.landscape }))
    onDone(await createNotebook(n))
  }
  return (
    <Modal title="新しいノート" onClose={onClose} footer={<><button className="btn" onClick={onClose}>キャンセル</button><button className="btn primary" onClick={create}>作成</button></>}>
      <label className="row-label">名前</label>
      <input className="field" autoFocus placeholder="無題のノート" value={n.name} onChange={(e) => set({ name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void create()} />
      <label className="row-label">用紙</label>
      <div className="choices">
        {(Object.keys(TEMPLATE_NAMES) as Template[]).map((t) => (
          <button key={t} className={'choice' + (n.template === t ? ' on' : '')} onClick={() => set({ template: t })}>
            <span className={'paper-prev t-' + t} style={{ background: PAPER[n.color].bg, color: PAPER[n.color].line }} />
            {TEMPLATE_NAMES[t]}
          </button>
        ))}
      </div>
      <label className="row-label">紙の色</label>
      <div className="seg">
        {(['white', 'yellow', 'dark'] as PaperColor[]).map((c) => (
          <button key={c} className={n.color === c ? 'on' : ''} onClick={() => set({ color: c })}>{{ white: '白', yellow: 'クリーム', dark: '黒' }[c]}</button>
        ))}
      </div>
      <label className="row-label">サイズと向き</label>
      <div className="row">
        <div className="seg">
          {Object.keys(SIZES).map((s) => (
            <button key={s} className={n.size === s ? 'on' : ''} onClick={() => set({ size: s })}>{s}</button>
          ))}
        </div>
        <div className="seg">
          <button className={!n.landscape ? 'on' : ''} onClick={() => set({ landscape: false })}>縦</button>
          <button className={n.landscape ? 'on' : ''} onClick={() => set({ landscape: true })}>横</button>
        </div>
      </div>
    </Modal>
  )
}

function MoveDialog({ items, item, onClose, onPick }: { items: Item[]; item: Item; onClose: () => void; onPick: (parent: string | null) => void }) {
  const banned = useMemo(() => descendants(items, item.id), [items, item])
  const folders = items.filter((i) => i.kind === 'folder' && !i.trashedAt && !banned.has(i.id))
  const tree = (parent: string | null, depth: number): { f: Item; depth: number }[] =>
    folders.filter((f) => (f.parent ?? null) === parent).sort((a, b) => a.name.localeCompare(b.name, 'ja')).flatMap((f) => [{ f, depth }, ...tree(f.id, depth + 1)])
  return (
    <Modal title={`「${item.name}」の移動先`} onClose={onClose}>
      <div className="tree">
        <button className={'tree-row' + (item.parent == null ? ' cur' : '')} onClick={() => onPick(null)}><Icon n="home" size={18} />書類(いちばん上)</button>
        {tree(null, 1).map(({ f, depth }) => (
          <button key={f.id} className={'tree-row' + (item.parent === f.id ? ' cur' : '')} style={{ paddingLeft: 12 + depth * 18 }} onClick={() => onPick(f.id)}>
            <span style={{ color: f.color }}><Icon n="folder" size={18} fill /></span>{f.name}
          </button>
        ))}
      </div>
    </Modal>
  )
}
