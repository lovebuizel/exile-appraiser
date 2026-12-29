import { inkReader } from './label-rects'
import type { Bitmap, Box } from './text-boxes'

/**
 * 「(等級 18)」的數字自己比對:WinRT OCR 常把 18 / 19 讀成「旧」之類的字,又不能猜(差一級價錢差很多)。
 * 數字只有十種、字型固定,拿縮到同一大小的樣子比對就夠了。
 */
export const GLYPH_W = 8
export const GLYPH_H = 12
/** 跟樣子的平均差(0–1)要小於這個,而且比第二像的明顯好 */
const DIFF_MAX = 0.2
const LEAD_MIN = 0.025

export interface DigitGlyph { ratio: number, cells: number[] }

/** 框尾是「…數字)」→ 各個數字的樣子(由左到右,一或兩個);不是 → null。看不到完整的右括號也算不是 */
export function tailDigits (img: Bitmap, b: Box): DigitGlyph[] | null {
  const { width, height, channels } = img
  const read = inkReader(img, b)
  if (b.x < 0 || b.y < 0 || b.x + b.w > width || b.y + b.h > height) return null
  const v = (x: number, y: number) => read((y * width + x) * channels)
  const hist = new Uint32Array(256)
  for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) hist[v(x, y)]++
  const at = (share: number) => { let c = 0; for (let n = 0; n < 256; n++) if ((c += hist[n]) >= b.w * b.h * share) return n; return 255 }
  const base = at(0.35)
  const ink = at(0.96)
  if (ink - base < 50) return null
  const min = base + (ink - base) * 0.45
  const right = b.x + b.w
  // 由右往左切成一個個字:右括號、數字(一或兩個)、再左邊那個字
  const runs: Box[] = []
  for (let x = right - 1, end = -1; x >= b.x - 1 && runs.length < 4; x--) {
    let lit = false
    if (x >= b.x) for (let y = b.y; y < b.y + b.h && !lit; y++) lit = v(x, y) >= min
    if (lit) { if (end < 0) end = x; continue }
    if (end < 0) continue
    let y0 = b.y
    let y1 = b.y + b.h - 1
    const row = (y: number) => { for (let i = x + 1; i <= end; i++) if (v(i, y) >= min) return true; return false }
    while (y0 < y1 && !row(y0)) y0++
    while (y1 > y0 && !row(y1)) y1--
    runs.push({ x: x + 1, y: y0, w: end - x, h: y1 - y0 + 1 })
    end = -1
  }
  const close = runs[0]
  if (!close || close.w > close.h * 0.45 || close.h < b.h * 0.55) return null
  const digit = (r: Box | undefined): r is Box => !!r && r.h >= close.h * 0.6 && r.h <= close.h * 0.93 && r.w <= r.h * 0.85 && r.w >= r.h * 0.2
  const out: Box[] = []
  for (let i = 1; i <= 3 && digit(runs[i]); i++) {
    const prev = runs[i - 1]
    if (i > 1 && prev.x - (runs[i].x + runs[i].w) > close.h * 0.25) break
    out.unshift(runs[i])
  }
  if (!out.length || out.length > 2) return null
  return out.map(r => ({ ratio: r.w / r.h, cells: shape(r, (x, y) => Math.min(1, Math.max(0, (v(x, y) - base) / (ink - base)))) }))
}

/** 縮成固定大小(每格取涵蓋範圍的平均) */
function shape (r: Box, v: (x: number, y: number) => number): number[] {
  const out: number[] = []
  for (let j = 0; j < GLYPH_H; j++) for (let i = 0; i < GLYPH_W; i++) {
    const x0 = r.x + r.w * i / GLYPH_W
    const x1 = r.x + r.w * (i + 1) / GLYPH_W
    const y0 = r.y + r.h * j / GLYPH_H
    const y1 = r.y + r.h * (j + 1) / GLYPH_H
    let sum = 0
    let n = 0
    for (let y = Math.floor(y0); y < y1; y++) for (let x = Math.floor(x0); x < x1; x++) {
      const a = Math.max(0, Math.min(x + 1, x1) - Math.max(x, x0)) * Math.max(0, Math.min(y + 1, y1) - Math.max(y, y0))
      sum += v(x, y) * a
      n += a
    }
    out.push(n ? sum / n : 0)
  }
  return out
}

/** 框尾「…18)」的等級(1–20);認不清楚 → null */
export function readLevel (img: Bitmap, b: Box): number | null {
  const glyphs = tailDigits(img, b)
  if (!glyphs) return null
  let level = 0
  for (const g of glyphs) {
    const rank = DIGITS.map((d, n) => ({ n, diff: d.cells.reduce((s, c, i) => s + Math.abs(c - g.cells[i]), 0) / d.cells.length + Math.abs(d.ratio - g.ratio) * 0.5 })).sort((x, y) => x.diff - y.diff)
    if (rank[0].diff > DIFF_MAX || rank[1].diff - rank[0].diff < LEAD_MIN) return null
    level = level * 10 + rank[0].n
  }
  return level >= 1 && level <= 20 ? level : null
}

/** 0–9 的樣子(遊戲字型,截圖平均);每格一個 0–9 的濃度 */
const glyph = (ratio: number, rows: string): DigitGlyph => ({ ratio, cells: [...rows.replace(/ /g, '')].map(c => Number(c) / 9) })
const DIGITS: DigitGlyph[] = [
  glyph(0.62, '01588510 16845851 39300583 78100186 86100187 86100188 86100188 87100187 78100185 49400482 16866851 12577411'),
  glyph(0.58, '02266000 38997000 14587000 00287000 00287000 00287000 00287000 00287000 00287000 00287000 33588332 99999995'),
  glyph(0.65, '14787410 68646950 53100782 00000582 00000682 00001861 00016830 00049400 00485000 04850000 48833333 99999997'),
  glyph(0.61, '14788510 58635961 12000692 00000592 00123861 00689610 00245871 00000395 10000187 62000495 68878961 12566311'),
  glyph(0.71, '00003740 00007950 00048850 00286750 00672750 03821750 17501750 69555875 68888988 11112861 00001750 11111751'),
  glyph(0.62, '16777772 28877772 28500000 28300000 29455310 29767961 01100495 00000187 00000187 42000494 78767861 14666411'),
  glyph(0.61, '01378851 04874684 28500011 58100000 77233310 87788861 88400386 87100178 68100178 39500186 04877871 11356311'),
  glyph(0.65, '77777776 77777897 11111672 00003830 00016710 00039300 00058100 00187100 00195000 00394000 00493000 11593111'),
  glyph(0.61, '01688610 17733771 39200292 39200182 17721571 03887830 38535871 76100385 94000178 87100187 17866871 11366311'),
  glyph(0.61, '03787310 48636851 86100482 94000185 95000287 78302797 16887587 01221186 00000392 12002871 58789720 13564112')
]
