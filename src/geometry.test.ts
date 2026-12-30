import { describe, expect, it } from 'vitest'
import { erasePrecise, eraseStandard, isScribble, pointInPoly, ptsTouchPoly, recognizeShape, strokeHit } from './geometry'

// 横一直線 (0,0)-(100,0) を 1pt 刻みで
const line = (): number[] => Array.from({ length: 101 }, (_, i) => [i, 0, 0.5]).flat()

describe('strokeHit', () => {
  it('線の近くは当たり、遠くは外れる', () => {
    expect(strokeHit(line(), 50, 3, 4)).toBe(true)
    expect(strokeHit(line(), 50, 10, 4)).toBe(false)
    expect(strokeHit([5, 5, 0.5], 6, 5, 2)).toBe(true)
  })
})

describe('erasePrecise', () => {
  it('触れていなければ null', () => {
    expect(erasePrecise(line(), 50, 30, 5)).toBeNull()
  })
  it('真ん中を消すと2本に分かれ、切り口は円の境界になる', () => {
    const r = erasePrecise(line(), 50, 0, 5)!
    expect(r).toHaveLength(2)
    expect(r[0].at(-3)).toBeCloseTo(45, 5)
    expect(r[1][0]).toBeCloseTo(55, 5)
    expect(r[0][0]).toBe(0)
    expect(r[1].at(-3)).toBe(100)
  })
  it('端を消すと1本だけ残る', () => {
    const r = erasePrecise(line(), 0, 0, 5)!
    expect(r).toHaveLength(1)
    expect(r[0][0]).toBeCloseTo(5, 5)
  })
  it('点の間隔が広い線(2点だけの直線)でも途中を切れる', () => {
    const r = erasePrecise([0, 0, 0.5, 100, 0, 0.5], 50, 0, 5)!
    expect(r).toHaveLength(2)
    expect(r[0]).toEqual([0, 0, 0.5, 45, 0, 0.5])
    expect(r[1][0]).toBeCloseTo(55, 5)
  })
  it('全部が円の中なら空になる', () => {
    expect(erasePrecise([1, 0, 0.5, 2, 0, 0.5], 1.5, 0, 5)).toEqual([])
    expect(erasePrecise([1, 0, 0.5], 1, 0, 5)).toEqual([])
  })
})

describe('eraseStandard', () => {
  it('触れた区間が落ちて2本になる', () => {
    const r = eraseStandard(line(), 50, 0, 5)!
    expect(r).toHaveLength(2)
    expect(r[0].at(-3)).toBeLessThanOrEqual(45)
    expect(r[1][0]).toBeGreaterThanOrEqual(55)
  })
  it('触れていなければ null', () => {
    expect(eraseStandard(line(), 50, 30, 5)).toBeNull()
  })
})

describe('投げ縄', () => {
  const sq = [0, 0, 10, 0, 10, 10, 0, 10]
  it('内外判定', () => {
    expect(pointInPoly(5, 5, sq)).toBe(true)
    expect(pointInPoly(15, 5, sq)).toBe(false)
  })
  it('1点でも入っていれば選択', () => {
    expect(ptsTouchPoly([20, 20, 0.5, 5, 5, 0.5], sq)).toBe(true)
    expect(ptsTouchPoly([20, 20, 0.5, 30, 30, 0.5], sq)).toBe(false)
  })
})

describe('recognizeShape', () => {
  const wobble = (i: number) => Math.sin(i * 1.7) * 0.8
  it('少し揺れた線は直線になる', () => {
    const pts = Array.from({ length: 60 }, (_, i) => [i * 3, 40 + i * 1.5 + wobble(i), 0.5]).flat()
    const s = recognizeShape(pts)!
    expect(s.kind).toBe('line')
    expect(s.pts).toHaveLength(6)
  })
  it('大きく曲がった線は変換しない', () => {
    const pts = Array.from({ length: 60 }, (_, i) => [i * 3, Math.sin(i / 8) * 40, 0.5]).flat()
    expect(recognizeShape(pts)).toBeNull()
  })
  it('手描きの丸は楕円になる', () => {
    const pts = Array.from({ length: 80 }, (_, i) => {
      const a = (i / 78) * Math.PI * 2
      return [100 + (50 + wobble(i)) * Math.cos(a), 100 + (35 + wobble(i)) * Math.sin(a), 0.5]
    }).flat()
    expect(recognizeShape(pts)!.kind).toBe('ellipse')
  })
  it('手描きの四角は長方形になる', () => {
    const p: number[] = []
    const side = (x0: number, y0: number, x1: number, y1: number) => {
      for (let i = 0; i < 20; i++) p.push(x0 + ((x1 - x0) * i) / 20 + wobble(i), y0 + ((y1 - y0) * i) / 20 + wobble(i + 3), 0.5)
    }
    side(10, 10, 110, 12)
    side(110, 12, 108, 70)
    side(108, 70, 12, 72)
    side(12, 72, 11, 12)
    const s = recognizeShape(p)!
    expect(s.kind).toBe('rect')
    expect(s.pts).toHaveLength(15)
  })
  it('手描きの三角は三角形になる', () => {
    const p: number[] = []
    const side = (x0: number, y0: number, x1: number, y1: number) => {
      for (let i = 0; i < 20; i++) p.push(x0 + ((x1 - x0) * i) / 20 + wobble(i), y0 + ((y1 - y0) * i) / 20, 0.5)
    }
    side(60, 10, 110, 90)
    side(110, 90, 10, 90)
    side(10, 90, 59, 12)
    expect(recognizeShape(p)!.kind).toBe('triangle')
  })
})

describe('isScribble', () => {
  it('往復の多い走り書きは true、普通の線は false', () => {
    const zig = Array.from({ length: 80 }, (_, i) => [(i % 10 < 5 ? i % 10 : 10 - (i % 10)) * 8, i * 0.3, 0.5]).flat()
    expect(isScribble(zig)).toBe(true)
    expect(isScribble(line())).toBe(false)
  })
})

import { tiltOf } from './geometry'
describe('tiltOf', () => {
  it('立てたペンは0、寝かせたペンは1', () => {
    expect(tiltOf({ altitudeAngle: Math.PI / 2 })).toBe(0)
    expect(tiltOf({ altitudeAngle: (20 * Math.PI) / 180 })).toBe(1)
    expect(tiltOf({})).toBe(0)
  })
  it('tiltX/tiltY からも求められる', () => {
    expect(tiltOf({ tiltX: 0, tiltY: 0 })).toBe(0)
    expect(tiltOf({ tiltX: 65, tiltY: 0 })).toBe(1)
    const mid = tiltOf({ tiltX: 45, tiltY: 0 })
    expect(mid).toBeGreaterThan(0.3)
    expect(mid).toBeLessThan(0.6)
  })
})
