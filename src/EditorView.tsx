// ノートを開いた画面: 上部バー・ツールバー・サイドバーと、エディタ本体の配置。
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { getItem, loadDocPages, putItem, putPages } from './db'
import { Editor } from './editor'
import { exportPdf, exportPng, safeName, saveFile } from './exporter'
import { PAPER, renderPageFull, TEMPLATE_NAMES } from './render'
import { loadSettings, PRESET_COLORS } from './settings'
import { MM, uid, type EraserMode, type Page, type PaperColor, type PenType, type Settings, type Template, type ToolName } from './types'
import { ask, Icon, MenuItem, Modal, Popover, toast, usePop, withBusy } from './ui'

const useSnap = (ed: Editor) => useSyncExternalStore(ed.subscribe, ed.getSnap)

const TOOLS: { t: ToolName; icon: string; label: string; key: string }[] = [
  { t: 'pen', icon: 'pen', label: 'ペン', key: 'P' },
  { t: 'highlighter', icon: 'highlighter', label: '蛍光ペン', key: 'H' },
  { t: 'eraser', icon: 'eraser', label: '消しゴム', key: 'E' },
  { t: 'lasso', icon: 'lasso', label: '投げ縄', key: 'V' },
  { t: 'text', icon: 'text', label: 'テキスト', key: 'T' },
  { t: 'tape', icon: 'tape', label: 'テープ', key: 'A' },
]

export function EditorView({ id, page, onBack }: { id: string; page?: number; onBack: () => void }) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [ed, setEd] = useState<Editor | null>(null)
  const [missing, setMissing] = useState(false)
  const [sidebar, setSidebar] = useState(false)

  useEffect(() => {
    let dead = false
    let inst: Editor | null = null
    ;(async () => {
      const item = await getItem(id)
      if (dead) return
      if (!item || item.kind !== 'notebook') return setMissing(true)
      let pages = await loadDocPages(item)
      if (!pages.length) {
        const blank: Page = { id: uid(), doc: item.id, w: 210 * MM, h: 297 * MM, bg: { kind: 'paper', template: 'blank', color: 'white' }, strokes: [], objs: [] }
        await putPages([blank])
        item.pages = [blank.id]
        await putItem(item)
        pages = [blank]
      }
      if (dead || !wrapRef.current) return
      if (page !== undefined) item.last = page
      inst = new Editor(wrapRef.current, item, pages, loadSettings())
      setEd(inst)
    })()
    const save = () => document.visibilityState === 'hidden' && void inst?.flush()
    document.addEventListener('visibilitychange', save)
    return () => {
      dead = true
      document.removeEventListener('visibilitychange', save)
      void inst?.dispose()
    }
  }, [id, page])

  const back = async () => {
    await ed?.dispose()
    onBack()
  }

  if (missing)
    return (
      <div className="empty full">
        <p>このノートは見つかりませんでした</p>
        <button className="btn primary" onClick={onBack}>ライブラリへ戻る</button>
      </div>
    )

  return (
    <div className="ed">
      {ed ? <Bars ed={ed} onBack={back} sidebar={sidebar} setSidebar={setSidebar} /> : <div className="ed-nav" />}
      <div className="ed-body">
        {ed && sidebar && <Sidebar ed={ed} />}
        <div className="ed-area">
          <div ref={wrapRef} className="ed-wrap" />
          {ed && <Floating ed={ed} />}
        </div>
      </div>
    </div>
  )
}

// ---------- 上部バーとツールバー ----------
function Bars({ ed, onBack, sidebar, setSidebar }: { ed: Editor; onBack: () => void; sidebar: boolean; setSidebar: (v: boolean) => void }) {
  const snap = useSnap(ed)
  const s = snap.settings
  const { pop, open, close } = usePop()
  const [name, setName] = useState(ed.item.name)
  const [paperDlg, setPaperDlg] = useState(false)
  const imgRef = useRef<HTMLInputElement>(null)
  const pdfRef = useRef<HTMLInputElement>(null)
  const tool = s.tool
  const slot = tool === 'pen' || tool === 'highlighter' || tool === 'tape' ? s[tool] : null
  const cur = ed.pages[snap.page]

  // キーボードショートカット
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || document.querySelector('.modal-back')) return
      const mod = e.ctrlKey || e.metaKey
      const k = e.key.toLowerCase()
      if (mod) {
        if (k === 'z') (e.preventDefault(), e.shiftKey ? ed.doRedo() : ed.doUndo())
        else if (k === 'y') (e.preventDefault(), ed.doRedo())
        else if (k === 'c') ed.copySel()
        else if (k === 'x') ed.cutSel()
        else if (k === 'v') ed.paste()
        else if (k === 'd') (e.preventDefault(), ed.duplicateSel())
        else if (k === '=' || k === '+') (e.preventDefault(), ed.zoomBy(1.2))
        else if (k === '-') (e.preventDefault(), ed.zoomBy(1 / 1.2))
        else if (k === '0' || k === '9') (e.preventDefault(), ed.zoomFit())
        return
      }
      if (ed.readOnly) return
      const hit = TOOLS.find((x) => x.key.toLowerCase() === k)
      if (hit) ed.setTool(hit.t)
      else if (k === 'delete' || k === 'backspace') ed.deleteSel()
      else if (k === 'escape') ed.clearSel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [ed])

  const set = (fn: (st: Settings) => void) => ed.setSettings(fn)

  const exportAll = () =>
    withBusy('PDF を作成中…', async (m) => {
      await ed.flush()
      const pdf = await exportPdf(ed.pages, (d, t) => m(`PDF を作成中… ${d}/${t} ページ`))
      await saveFile(pdf, safeName(ed.item.name) + '.pdf', 'application/pdf')
    })

  const rename = async () => {
    const n = await ask.text('ノートの名前', name)
    if (!n) return
    ed.item.name = n
    await putItem(ed.item)
    setName(n)
  }

  return (
    <>
      <div className={'ed-nav' + (snap.readOnly ? ' ro' : '')}>
        <button className="icon-btn" onClick={onBack} aria-label="ライブラリへ戻る"><Icon n="back" /></button>
        <button className={'icon-btn' + (sidebar ? ' on' : '')} onClick={() => setSidebar(!sidebar)} aria-label="ページ一覧"><Icon n="sidebar" /></button>
        <button className="icon-btn" onClick={(e) => open('search', e.currentTarget)} aria-label="検索"><Icon n="search" /></button>
        <button className="ed-title" onClick={rename} title="名前を変更">{name}</button>
        <div className="grow" />
        <button className="icon-btn" disabled={!snap.canUndo} onClick={() => ed.doUndo()} aria-label="取り消す"><Icon n="undo" /></button>
        <button className="icon-btn" disabled={!snap.canRedo} onClick={() => ed.doRedo()} aria-label="やり直す"><Icon n="redo" /></button>
        <button className="icon-btn" onClick={() => void ed.addPage(snap.page)} aria-label="ページを追加" title="この後ろにページを追加"><Icon n="plus" /></button>
        <button className={'icon-btn' + (snap.bookmark ? ' marked' : '')} onClick={() => ed.toggleBookmark()} aria-label="ブックマーク"><Icon n="bookmark" fill={snap.bookmark} /></button>
        <button className={'mode-btn' + (snap.readOnly ? ' ro' : '')} onClick={() => ed.setReadOnly(!snap.readOnly)} title="編集と閲覧を切り替え">
          <Icon n={snap.readOnly ? 'eye' : 'pen'} size={18} />{snap.readOnly ? '閲覧' : '編集'}
        </button>
        <button className="icon-btn" onClick={(e) => open('more', e.currentTarget)} aria-label="その他"><Icon n="more" /></button>
      </div>

      {!snap.readOnly && (
        <div className="ed-tools">
          <div className="tool-group">
            {TOOLS.map((x) => (
              <button key={x.t} className={'tool' + (tool === x.t ? ' on' : '')} title={`${x.label} (${x.key})`} aria-label={x.label}
                onClick={(e) => (tool === x.t ? x.t !== 'lasso' && x.t !== 'text' && open('tool', e.currentTarget) : ed.setTool(x.t))}>
                <Icon n={x.icon} />
              </button>
            ))}
            <button className="tool" title="画像を挿入" aria-label="画像を挿入" onClick={() => imgRef.current?.click()}><Icon n="image" /></button>
          </div>
          <div className="sep" />
          {slot && (
            <>
              <div className="tool-group">
                {slot.widths.map((w, i) => (
                  <button key={i} className={'slot' + (slot.wi === i ? ' on' : '')} aria-label={`太さ ${(w / MM).toFixed(2)} mm`}
                    onClick={(e) => (slot.wi === i ? open('width', e.currentTarget) : set((st) => void ((st[tool as 'pen'].wi = i))))}>
                    <span className="dot" style={{ width: dotSize(w, tool), height: dotSize(w, tool) }} />
                  </button>
                ))}
              </div>
              <div className="sep" />
              <div className="tool-group colors">
                {slot.colors.map((c, i) => (
                  <button key={i} className={'slot' + (slot.ci === i ? ' on' : '')} aria-label={`色 ${c}`}
                    onClick={(e) => (slot.ci === i ? open('color', e.currentTarget) : set((st) => void ((st[tool as 'pen'].ci = i))))}>
                    <span className="chip" style={{ background: c }} />
                  </button>
                ))}
                {slot.colors.length < 12 && (
                  <button className="slot add" aria-label="色を追加" onClick={(e) => {
                    set((st) => {
                      const t = st[tool as 'pen']
                      t.colors.push(t.colors[t.ci])
                      t.ci = t.colors.length - 1
                    })
                    open('color', e.currentTarget)
                  }}><Icon n="plus" size={16} /></button>
                )}
              </div>
            </>
          )}
          {tool === 'eraser' && (
            <div className="tool-group">
              {s.eraser.sizes.map((w, i) => (
                <button key={i} className={'slot' + (s.eraser.si === i ? ' on' : '')} aria-label={`消しゴムの大きさ ${i + 1}`} onClick={() => set((st) => void (st.eraser.si = i))}>
                  <span className="ring" style={{ width: 8 + i * 7, height: 8 + i * 7 }} />
                </button>
              ))}
              <span className="hint">{{ precision: '精密', standard: '標準', stroke: 'ストローク' }[s.eraser.mode]}</span>
            </div>
          )}
          {tool === 'text' && (
            <div className="tool-group">
              <button className="slot" onClick={() => set((st) => void (st.text.size = Math.max(6, st.text.size - 2)))} aria-label="文字を小さく"><Icon n="minus" size={16} /></button>
              <span className="hint">{s.text.size} pt</span>
              <button className="slot" onClick={() => set((st) => void (st.text.size = Math.min(96, st.text.size + 2)))} aria-label="文字を大きく"><Icon n="plus" size={16} /></button>
              <button className="slot on" onClick={(e) => open('textcolor', e.currentTarget)} aria-label="文字の色"><span className="chip" style={{ background: s.text.color }} /></button>
              <span className="hint">ページをタップして入力</span>
            </div>
          )}
          {tool === 'lasso' && <span className="hint">囲んで選択・タップでも選択できます</span>}
        </div>
      )}

      <input ref={imgRef} type="file" accept="image/*" hidden onChange={(e) => {
        const f = e.target.files?.[0]
        e.target.value = ''
        if (f) void withBusy('画像を読み込み中…', () => ed.insertImage(f))
      }} />
      <input ref={pdfRef} type="file" accept="application/pdf" hidden onChange={(e) => {
        const f = e.target.files?.[0]
        e.target.value = ''
        if (f) void withBusy('PDF を読み込み中…', async (m) => ed.appendPdf(await f.arrayBuffer(), (d, t) => m(`PDF を読み込み中… ${d}/${t} ページ`)))
      }} />

      {pop?.key === 'tool' && (
        <Popover rect={pop.rect} onClose={close} width={280}>
          <ToolSettings ed={ed} s={s} close={close} />
        </Popover>
      )}
      {pop?.key === 'width' && slot && (
        <Popover rect={pop.rect} onClose={close} width={260}>
          <div className="pad">
            <div className="row between"><b>太さ</b><span>{(slot.widths[slot.wi] / MM).toFixed(2)} mm</span></div>
            <input type="range" className="range" {...widthRange(tool)} value={slot.widths[slot.wi] / MM}
              onChange={(e) => set((st) => void ((st[tool as 'pen'].widths[st[tool as 'pen'].wi] = Number(e.target.value) * MM)))} />
          </div>
        </Popover>
      )}
      {(pop?.key === 'color' || pop?.key === 'textcolor') && (
        <Popover rect={pop.rect} onClose={close} width={252}>
          <ColorPicker
            value={pop.key === 'textcolor' ? s.text.color : slot ? slot.colors[slot.ci] : '#000000'}
            onPick={(c) => set((st) => {
              if (pop.key === 'textcolor') st.text.color = c
              else st[tool as 'pen'].colors[st[tool as 'pen'].ci] = c
            })}
            onRemove={pop.key === 'color' && slot && slot.colors.length > 1 ? () => {
              set((st) => {
                const t = st[tool as 'pen']
                t.colors.splice(t.ci, 1)
                t.ci = Math.max(0, t.ci - 1)
              })
              close()
            } : undefined}
          />
        </Popover>
      )}
      {pop?.key === 'search' && (
        <Popover rect={pop.rect} onClose={close} width={340}>
          <SearchPanel ed={ed} close={close} />
        </Popover>
      )}
      {pop?.key === 'more' && (
        <Popover rect={pop.rect} onClose={close} width={270}>
          <MenuItem icon="note" label="ページ番号を指定して移動" onClick={async () => {
            close()
            const v = await ask.text(`移動先のページ (1〜${snap.count})`, String(snap.page + 1))
            const n = Number(v)
            if (v && n >= 1) ed.goToPage(n - 1)
          }} />
          {snap.hasClip && <MenuItem icon="copy" label="貼り付け" onClick={() => (close(), ed.paste())} />}
          {cur?.bg.kind === 'paper' && <MenuItem icon="note" label="このページの用紙を変更" onClick={() => (close(), setPaperDlg(true))} />}
          <MenuItem icon="copy" label="このページを複製" onClick={() => (close(), void ed.duplicatePage(snap.page))} />
          <MenuItem icon="eraser" label="このページの書き込みを消去" onClick={() => (close(), ed.clearPage(snap.page))} />
          <MenuItem icon="trash" danger label="このページを削除" onClick={async () => {
            close()
            if (await ask.confirm(`${snap.page + 1} ページ目を削除しますか?`, 'この操作は取り消せません。', '削除', true)) await ed.deletePage(snap.page)
          }} />
          <div className="menu-sep" />
          <MenuItem icon="import" label="PDF を後ろに追加" onClick={() => (close(), pdfRef.current?.click())} />
          <MenuItem icon="export" label="PDF で書き出す" onClick={() => (close(), void exportAll())} />
          <MenuItem icon="image" label="このページを画像で書き出す" onClick={() => {
            close()
            void withBusy('画像を作成中…', async () => saveFile(await exportPng(ed.pages[snap.page]), `${safeName(ed.item.name)}-${snap.page + 1}.png`, 'image/png'))
          }} />
          <div className="menu-sep" />
          <MenuItem label="指でも描く" checked={s.fingerDraw} onClick={() => set((st) => void (st.fingerDraw = !st.fingerDraw))} />
          <MenuItem label="指タップ操作(2本=取り消し ほか)" checked={s.fingerTaps} onClick={() => set((st) => void (st.fingerTaps = !st.fingerTaps))} />
          <MenuItem label="赤シートをかぶせる" checked={s.redSheet} onClick={() => set((st) => void (st.redSheet = !st.redSheet))} />
          <MenuItem label="テープをすべて開く" onClick={() => (close(), ed.setAllTape(true))} />
          <MenuItem label="テープをすべて隠す" onClick={() => (close(), ed.setAllTape(false))} />
        </Popover>
      )}
      {paperDlg && cur?.bg.kind === 'paper' && <PaperDialog bg={cur.bg} onClose={() => setPaperDlg(false)} onPick={(template, color) => void ed.setPaper(snap.page, { kind: 'paper', template, color })} />}
    </>
  )
}

const dotSize = (w: number, tool: ToolName) => Math.max(3, Math.min(20, tool === 'pen' ? w * 4.2 : w * 0.85))
const widthRange = (tool: ToolName) => (tool === 'pen' ? { min: 0.1, max: 5, step: 0.05 } : { min: 1, max: 20, step: 0.5 })

function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <button className="toggle-row" onClick={() => onChange(!value)} role="switch" aria-checked={value}>
      <span>{label}</span>
      <span className={'switch' + (value ? ' on' : '')} />
    </button>
  )
}

function ToolSettings({ ed, s, close }: { ed: Editor; s: Settings; close: () => void }) {
  const set = (fn: (st: Settings) => void) => ed.setSettings(fn)
  if (s.tool === 'pen')
    return (
      <div className="pad">
        <div className="seg">
          {(['ball', 'fountain', 'brush'] as PenType[]).map((p) => (
            <button key={p} className={s.pen.type === p ? 'on' : ''} onClick={() => set((st) => void (st.pen.type = p))}>{{ ball: 'ボールペン', fountain: '万年筆', brush: '筆ペン' }[p]}</button>
          ))}
        </div>
        <Toggle label="止めると図形に整える" value={s.pen.hold} onChange={(v) => set((st) => void (st.pen.hold = v))} />
        <Toggle label="ぐしゃぐしゃ書きで消す" value={s.pen.scribble} onChange={(v) => set((st) => void (st.pen.scribble = v))} />
        <div className="row between"><span>手ぶれ補正</span><span>{Math.round(s.pen.stabilize * 100)}%</span></div>
        <input type="range" className="range" min={0} max={0.8} step={0.05} value={s.pen.stabilize} onChange={(e) => set((st) => void (st.pen.stabilize = Number(e.target.value)))} />
      </div>
    )
  if (s.tool === 'highlighter')
    return (
      <div className="pad">
        <Toggle label="まっすぐ引く" value={s.highlighter.straight} onChange={(v) => set((st) => void (st.highlighter.straight = v))} />
        <Toggle label="止めると図形に整える" value={s.highlighter.hold} onChange={(v) => set((st) => void (st.highlighter.hold = v))} />
      </div>
    )
  if (s.tool === 'eraser')
    return (
      <div className="pad">
        <div className="seg">
          {(['precision', 'standard', 'stroke'] as EraserMode[]).map((m) => (
            <button key={m} className={s.eraser.mode === m ? 'on' : ''} onClick={() => set((st) => void (st.eraser.mode = m))}>{{ precision: '精密', standard: '標準', stroke: 'ストローク' }[m]}</button>
          ))}
        </div>
        <p className="tiny">{{ precision: '消しゴムの円が触れた部分だけを消します', standard: '触れた線を小さな区間ごとに消します', stroke: '触れた線を1本まるごと消します' }[s.eraser.mode]}</p>
        <Toggle label="消したら書くツールに戻る" value={s.eraser.auto} onChange={(v) => set((st) => void (st.eraser.auto = v))} />
        <div className="menu-sep" />
        <p className="tiny">消す対象</p>
        <Toggle label="ペン" value={s.eraser.filter.pen} onChange={(v) => set((st) => void (st.eraser.filter.pen = v))} />
        <Toggle label="蛍光ペン" value={s.eraser.filter.highlighter} onChange={(v) => set((st) => void (st.eraser.filter.highlighter = v))} />
        <Toggle label="テープ" value={s.eraser.filter.tape} onChange={(v) => set((st) => void (st.eraser.filter.tape = v))} />
      </div>
    )
  if (s.tool === 'tape')
    return (
      <div className="pad">
        <Toggle label="まっすぐ引く" value={s.tape.straight} onChange={(v) => set((st) => void (st.tape.straight = v))} />
        <p className="tiny">テープは指でタップすると開閉できます(閲覧モードではペンやマウスでも開閉できます)。</p>
        <MenuItem label="すべて開く" onClick={() => (close(), ed.setAllTape(true))} />
        <MenuItem label="すべて隠す" onClick={() => (close(), ed.setAllTape(false))} />
        <MenuItem danger label="このページのテープを削除" onClick={() => (close(), ed.removeTapeOnPage())} />
      </div>
    )
  return null
}

export function ColorPicker({ value, onPick, onRemove }: { value: string; onPick: (c: string) => void; onRemove?: () => void }) {
  return (
    <div className="pad">
      <div className="palette">
        {PRESET_COLORS.map((c) => (
          <button key={c} className={'swatch' + (c.toLowerCase() === value.toLowerCase() ? ' on' : '')} style={{ background: c }} aria-label={c} onClick={() => onPick(c)} />
        ))}
      </div>
      <label className="row between custom-color">
        <span>自由に選ぶ</span>
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'} onChange={(e) => onPick(e.target.value)} />
      </label>
      {onRemove && <MenuItem danger icon="trash" label="この色の枠を削除" onClick={onRemove} />}
    </div>
  )
}

function SearchPanel({ ed, close }: { ed: Editor; close: () => void }) {
  const [q, setQ] = useState('')
  const hits = q.trim() ? ed.search(q) : []
  return (
    <div className="pad">
      <input className="field" autoFocus placeholder="このノートの中を検索" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="search-results">
        {q.trim() && !hits.length && <p className="tiny">見つかりませんでした(検索できるのは PDF の文字と打ち込んだ文字です)</p>}
        {hits.map((h) => (
          <button key={h.index} className="hit" onClick={() => (close(), ed.goToPage(h.index))}>
            <b>{h.index + 1} ページ</b>
            <div className="snippet">…{h.snippet}…</div>
          </button>
        ))}
      </div>
    </div>
  )
}

function PaperDialog({ bg, onClose, onPick }: { bg: { template: Template; color: PaperColor }; onClose: () => void; onPick: (t: Template, c: PaperColor) => void }) {
  const [t, setT] = useState(bg.template)
  const [c, setC] = useState(bg.color)
  return (
    <Modal title="用紙を変更" onClose={onClose} footer={<button className="btn primary" onClick={onClose}>完了</button>}>
      <div className="choices">
        {(Object.keys(TEMPLATE_NAMES) as Template[]).map((x) => (
          <button key={x} className={'choice' + (t === x ? ' on' : '')} onClick={() => (setT(x), onPick(x, c))}>
            <span className={'paper-prev t-' + x} style={{ background: PAPER[c].bg, color: PAPER[c].line }} />
            {TEMPLATE_NAMES[x]}
          </button>
        ))}
      </div>
      <label className="row-label">紙の色</label>
      <div className="seg">
        {(['white', 'yellow', 'dark'] as PaperColor[]).map((x) => (
          <button key={x} className={c === x ? 'on' : ''} onClick={() => (setC(x), onPick(t, x))}>{{ white: '白', yellow: 'クリーム', dark: '黒' }[x]}</button>
        ))}
      </div>
    </Modal>
  )
}

// ---------- ページの上に浮かぶ部品 ----------
function Floating({ ed }: { ed: Editor }) {
  const snap = useSnap(ed)
  const { pop, open, close } = usePop()
  const sel = snap.sel
  return (
    <>
      <button className="page-ind" title="ページを指定して移動" onClick={async () => {
        const v = await ask.text(`移動先のページ (1〜${snap.count})`, String(snap.page + 1))
        const n = Number(v)
        if (v && n >= 1) ed.goToPage(n - 1)
      }}>{snap.page + 1} / {snap.count}</button>
      <div className="zoom-ctl">
        <button onClick={() => ed.zoomBy(1 / 1.25)} aria-label="縮小"><Icon n="minus" size={16} /></button>
        <button className="pct" onClick={() => ed.zoomFit()} title="幅に合わせる">{snap.zoomPct}%</button>
        <button onClick={() => ed.zoomBy(1.25)} aria-label="拡大"><Icon n="plus" size={16} /></button>
      </div>
      {sel && !snap.readOnly && (
        <div className="sel-bar" style={{ left: Math.max(8, sel.x + sel.w / 2), top: Math.max(8, sel.y - 52) }}>
          <button onClick={() => (ed.copySel(), toast('コピーしました'))}>コピー</button>
          <button onClick={() => ed.cutSel()}>切り取り</button>
          <button onClick={() => ed.duplicateSel()}>複製</button>
          <button onClick={(e) => open('recolor', e.currentTarget)}>色</button>
          <button className="danger" onClick={() => ed.deleteSel()}>削除</button>
        </div>
      )}
      {pop?.key === 'recolor' && (
        <Popover rect={pop.rect} onClose={close} width={252}>
          <ColorPicker value="" onPick={(c) => ed.recolorSel(c)} />
        </Popover>
      )}
    </>
  )
}

// ---------- ページ一覧 ----------
function Sidebar({ ed }: { ed: Editor }) {
  const snap = useSnap(ed)
  const [only, setOnly] = useState(false)
  const { pop, open, close } = usePop()
  const [target, setTarget] = useState(0)
  const curRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // 新しいブラウザでは scrollIntoView が Promise を返すので、戻り値を捨てる
    void curRef.current?.scrollIntoView({ block: 'nearest' })
  }, [snap.page])
  return (
    <aside className="ed-side">
      <div className="seg small">
        <button className={!only ? 'on' : ''} onClick={() => setOnly(false)}>すべて</button>
        <button className={only ? 'on' : ''} onClick={() => setOnly(true)}>ブックマーク</button>
      </div>
      <div className="thumbs">
        {snap.pages.map((p, i) =>
          only && !p.bookmark ? null : (
            <div key={p.id} ref={i === snap.page ? curRef : undefined} className={'thumb' + (i === snap.page ? ' cur' : '')}>
              <button className="thumb-btn" onClick={() => ed.goToPage(i, false)} aria-label={`${i + 1} ページ`}>
                <Thumb page={p} rev={ed.revs.get(p.id) ?? 0} />
              </button>
              <div className="thumb-meta">
                <span>{i + 1}</span>
                {p.bookmark && <span className="marked"><Icon n="bookmark" size={13} fill /></span>}
                <button className="icon-btn sm" aria-label="ページのメニュー" onClick={(e) => (setTarget(i), open('page', e.currentTarget))}><Icon n="more" size={16} /></button>
              </div>
            </div>
          ),
        )}
        {only && !snap.pages.some((p) => p.bookmark) && <p className="tiny pad">ブックマークしたページはまだありません</p>}
      </div>
      {pop?.key === 'page' && (
        <Popover rect={pop.rect} onClose={close} width={210}>
          <MenuItem icon="up" label="前へ移動" disabled={target === 0} onClick={() => (close(), void ed.movePage(target, target - 1))} />
          <MenuItem icon="down" label="後ろへ移動" disabled={target >= snap.count - 1} onClick={() => (close(), void ed.movePage(target, target + 1))} />
          <MenuItem icon="plus" label="後ろにページを追加" onClick={() => (close(), void ed.addPage(target))} />
          <MenuItem icon="bookmark" label={snap.pages[target]?.bookmark ? 'ブックマークを外す' : 'ブックマーク'} onClick={() => (close(), ed.toggleBookmark(target))} />
          <MenuItem icon="copy" label="複製" onClick={() => (close(), void ed.duplicatePage(target))} />
          <MenuItem icon="trash" danger label="削除" onClick={async () => {
            close()
            if (await ask.confirm(`${target + 1} ページ目を削除しますか?`, 'この操作は取り消せません。', '削除', true)) await ed.deletePage(target)
          }} />
        </Popover>
      )}
    </aside>
  )
}

function Thumb({ page, rev }: { page: Page; rev: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current!
    let dead = false
    const draw = async () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      const src = await renderPageFull(page, (116 * dpr) / page.w)
      if (dead) return
      c.width = src.width
      c.height = src.height
      c.getContext('2d')!.drawImage(src, 0, 0)
    }
    // 見えている分だけ描く(ページ数の多い PDF でも重くならないように)
    const io = new IntersectionObserver((e) => {
      if (e.some((x) => x.isIntersecting)) {
        io.disconnect()
        const t = setTimeout(() => void draw(), rev ? 350 : 0)
        cleanup = () => clearTimeout(t)
      }
    })
    let cleanup = () => {}
    io.observe(c)
    return () => {
      dead = true
      io.disconnect()
      cleanup()
    }
  }, [page, rev])
  return <canvas ref={ref} style={{ aspectRatio: `${page.w} / ${page.h}` }} />
}
