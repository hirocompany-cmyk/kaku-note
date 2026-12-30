// 画面の小さな共通部品(アイコン・ポップオーバー・ダイアログ・通知)。
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

const ICONS: Record<string, string> = {
  back: 'M15 5l-7 7 7 7',
  sidebar: 'M4 5h16v14H4zM9 5v14',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  undo: 'M8 5L3 10l5 5M3 10h11a5.5 5.5 0 0 1 0 11h-3',
  redo: 'M16 5l5 5-5 5M21 10H10a5.5 5.5 0 0 0 0 11h3',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  pen: 'M4 20l1-4L16 5l3 3L8 19l-4 1zM14 7l3 3',
  highlighter: 'M10 14l-5 5h5l2.5-2.5M10 14l8-9 4 4-9 8zM4 22h16',
  eraser: 'M8 19l-4-4L14 5l6 6-8 8H8zM9 10l6 6M12 19h8',
  lasso: 'M12 4c5 0 9 2.5 9 6s-4 6-9 6-9-2.5-9-6 4-6 9-6zM8 15.5c0 2-1 4-3.5 5',
  text: 'M5 6h14M12 6v13M9 19h6',
  tape: 'M3 9h18v6H3zM7 9v6M17 9v6',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4',
  bookmark: 'M7 4h10v17l-5-4-5 4z',
  star: 'M12 3l2.7 5.6 6.1.8-4.5 4.3 1.1 6.1L12 16.9 6.6 19.8l1.1-6.1L3.2 9.4l6.1-.8z',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  export: 'M12 15V4M8 8l4-4 4 4M5 14v5h14v-5',
  import: 'M12 4v11M8 11l4 4 4-4M5 14v5h14v-5',
  x: 'M6 6l12 12M18 6L6 18',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  copy: 'M9 9h11v11H9zM5 15V4h11',
  note: 'M6 3h12v18H6zM9 8h6M9 12h6',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  check: 'M5 12l5 5 9-10',
  home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z',
}

export function Icon({ n, size = 22, fill }: { n: string; size?: number; fill?: boolean }) {
  if (n === 'more')
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
        <circle cx="6" cy="12" r="1.8" />
        <circle cx="12" cy="12" r="1.8" />
        <circle cx="18" cy="12" r="1.8" />
      </svg>
    )
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={fill ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={ICONS[n] ?? ''} />
    </svg>
  )
}

// ---------- ポップオーバー ----------
export interface PopState {
  rect: DOMRect
  key: string
}

export function usePop() {
  const [pop, setPop] = useState<PopState | null>(null)
  const open = (key: string, target: Element) => setPop({ key, rect: target.getBoundingClientRect() })
  return { pop, open, close: () => setPop(null) }
}

export function Popover({ rect, onClose, children, width }: { rect: DOMRect; onClose: () => void; children: ReactNode; width?: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    const w = el.offsetWidth, h = el.offsetHeight
    let left = rect.left + rect.width / 2 - w / 2
    left = Math.max(8, Math.min(window.innerWidth - w - 8, left))
    let top = rect.bottom + 8
    if (top + h > window.innerHeight - 8) top = Math.max(8, rect.top - h - 8)
    setPos({ left, top })
  }, [rect, children])
  return (
    <div className="pop-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className="pop" style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, width, visibility: pos ? 'visible' : 'hidden' }}>
        {children}
      </div>
    </div>
  )
}

export function MenuItem({ icon, label, onClick, danger, checked, disabled }: { icon?: string; label: string; onClick: () => void; danger?: boolean; checked?: boolean; disabled?: boolean }) {
  return (
    <button className={'menu-item' + (danger ? ' danger' : '')} onClick={onClick} disabled={disabled}>
      {icon && <Icon n={icon} size={19} />}
      <span>{label}</span>
      {checked && <Icon n="check" size={18} />}
    </button>
  )
}

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={'modal' + (wide ? ' wide' : '')} role="dialog" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="閉じる">
            <Icon n="x" />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  )
}

// ---------- 関数から呼べるダイアログ ----------
type Dlg =
  | { kind: 'prompt'; title: string; value: string; resolve: (v: string | null) => void }
  | { kind: 'confirm'; title: string; message: string; ok: string; danger: boolean; resolve: (v: boolean) => void }

let pushDlg: (d: Dlg | null) => void = () => {}
let pushToast: (m: string) => void = () => {}
let pushBusy: (m: string | null) => void = () => {}

export const ask = {
  text: (title: string, value = '') => new Promise<string | null>((resolve) => pushDlg({ kind: 'prompt', title, value, resolve })),
  confirm: (title: string, message = '', ok = 'OK', danger = false) =>
    new Promise<boolean>((resolve) => pushDlg({ kind: 'confirm', title, message, ok, danger, resolve })),
}
export const toast = (m: string) => pushToast(m)
export const busy = (m: string | null) => pushBusy(m)

/** 時間のかかる処理を「処理中」表示つきで実行し、失敗したら通知する */
export async function withBusy<T>(label: string, fn: (set: (m: string) => void) => Promise<T>): Promise<T | undefined> {
  busy(label)
  try {
    return await fn((m) => busy(m))
  } catch (e) {
    console.error(e)
    toast('失敗しました: ' + ((e as Error).message || '不明なエラー'))
    return undefined
  } finally {
    busy(null)
  }
}

export function Host() {
  const [dlg, setDlg] = useState<Dlg | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busyMsg, setBusy] = useState<string | null>(null)
  const [val, setVal] = useState('')
  useEffect(() => {
    pushDlg = (d) => {
      setDlg(d)
      if (d?.kind === 'prompt') setVal(d.value)
    }
    let t = 0
    pushToast = (m) => {
      setMsg(m)
      clearTimeout(t)
      t = window.setTimeout(() => setMsg(null), 3200)
    }
    pushBusy = setBusy
  }, [])
  const done = (v: string | null | boolean) => {
    if (!dlg) return
    setDlg(null)
    ;(dlg.resolve as (x: unknown) => void)(v)
  }
  return (
    <>
      {dlg?.kind === 'prompt' && (
        <Modal title={dlg.title} onClose={() => done(null)} footer={<><button className="btn" onClick={() => done(null)}>キャンセル</button><button className="btn primary" onClick={() => done(val.trim() || null)}>OK</button></>}>
          <input className="field" autoFocus value={val} onChange={(e) => setVal(e.target.value)} onFocus={(e) => e.target.select()} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && done(val.trim() || null)} />
        </Modal>
      )}
      {dlg?.kind === 'confirm' && (
        <Modal title={dlg.title} onClose={() => done(false)} footer={<><button className="btn" onClick={() => done(false)}>キャンセル</button><button className={'btn ' + (dlg.danger ? 'danger' : 'primary')} onClick={() => done(true)}>{dlg.ok}</button></>}>
          {dlg.message && <p className="muted">{dlg.message}</p>}
        </Modal>
      )}
      {busyMsg && (
        <div className="busy">
          <div className="busy-box">
            <div className="spinner" />
            {busyMsg}
          </div>
        </div>
      )}
      {msg && <div className="toast">{msg}</div>}
    </>
  )
}
