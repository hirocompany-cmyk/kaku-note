// ツールの設定(色・太さ・消しゴムの種類など)。端末に保存し、次回も同じ状態で始まる。
import { MM, type Settings } from './types'

const KEY = 'kaku.settings.v1'

export function defaultSettings(): Settings {
  return {
    tool: 'pen',
    lastWrite: 'pen',
    pen: {
      type: 'ball',
      hold: true,
      stabilize: 0.4,
      scribble: false,
      widths: [0.3 * MM, 0.5 * MM, 0.9 * MM],
      wi: 1,
      colors: ['#1b1b1f', '#1f5fd6', '#d92c2c'],
      ci: 0,
    },
    highlighter: {
      straight: false,
      hold: true,
      widths: [3 * MM, 5 * MM, 8 * MM],
      wi: 1,
      colors: ['#ffe14a', '#8fe08a', '#ff9fc6'],
      ci: 0,
    },
    tape: {
      straight: true,
      widths: [4 * MM, 6 * MM, 9 * MM],
      wi: 1,
      colors: ['#f1c9a0', '#a9d4f7', '#c8c8cc'],
      ci: 0,
    },
    eraser: { mode: 'precision', sizes: [5, 10, 20], si: 1, auto: false, filter: { pen: true, highlighter: true, tape: true } },
    text: { size: 14, color: '#1b1b1f' },
    fingerDraw: false,
    fingerTaps: true,
    redSheet: false,
  }
}

export function loadSettings(): Settings {
  const d = defaultSettings()
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (!raw) return d
    return {
      ...d,
      ...raw,
      pen: { ...d.pen, ...raw.pen },
      highlighter: { ...d.highlighter, ...raw.highlighter },
      tape: { ...d.tape, ...raw.tape },
      eraser: { ...d.eraser, ...raw.eraser, filter: { ...d.eraser.filter, ...raw.eraser?.filter } },
      text: { ...d.text, ...raw.text },
      redSheet: false,
    }
  } catch {
    return d
  }
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s))
  } catch {
    /* 保存できなくても動作は続ける */
  }
}

export const PRESET_COLORS = [
  '#1b1b1f', '#5c5f66', '#9aa0a6', '#ffffff', '#d92c2c', '#f2711c', '#f5b800', '#ffe14a',
  '#2f9e44', '#8fe08a', '#12a3a3', '#1f5fd6', '#74b3ff', '#7048e8', '#c43fb5', '#ff9fc6',
  '#8b5a2b', '#f1c9a0', '#ff9797', '#009000',
]
