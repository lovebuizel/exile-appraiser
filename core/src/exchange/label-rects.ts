/**
 * 地上標籤的第二種找法:先找標籤的長方形,再用字的顏色挑出字(純函式)。
 * 標籤底是半透明的,後面有很亮的東西(白水晶、火光)時字的四周不乾淨,`text-boxes.ts` 靠「上下緣是乾淨的底」會整個跳過。
 * 這時還有兩個特徵:四條邊整條一起變暗(2026-12-29 使用者截圖實測 ≥ 99%),而且整串字是同一個顏色(亮的像素裡佔四成五以上;地形沒有)。
 */
import type { Bitmap, Box } from './text-boxes'

/** 跨過邊線,明度至少差這麼多 */
const STEP = 4
/** 邊線可以斷一個像素 */
const GAP = 2
/** 邊線兩端可能多連到幾個字高的地形(剛好也同方向變暗)→ 往內找直邊 */
const REACH = 0.8
/** 直邊至少這麼多比例看得到 */
const SIDE_MIN = 0.75
/** 跟字差不多亮以上的像素裡,至少這麼多是字色(透過標籤的光都比字暗) */
const INK_SHARE = 0.45
/** 每個色版差多少以內算同一個顏色 */
const INK_NEAR = 14

interface Run { x: number, r: number }

/** 標籤裡的字框,`ink` = 字的顏色 */
export function labelRects (img: Bitmap, v: Uint8Array, k: number, hidden: Uint8Array | null): Box[] {
  const { width: w, height: h } = img
  const minH = Math.round(18 * k)
  const maxH = Math.round(50 * k)
  /** 第 y 列與上下鄰居的明度差,往 `sign` 方向連續成立的段 */
  const runs = (y: number, sign: 1 | -1): Run[] => {
    const out: Run[] = []
    let from = -1
    let last = -1
    const close = () => { if (from >= 0 && last - from >= minH * 1.5) out.push({ x: from, r: last + 1 }); from = -1 }
    for (let x = 0, i = y * w; x < w; x++, i++) {
      if ((v[i - w] - v[i + w]) * sign >= STEP || (from >= 0 && hidden?.[i])) { if (from < 0) from = x; last = x } else if (from >= 0 && x - last > GAP) close()
    }
    close()
    return out
  }
  const tops: Run[][] = []
  const bottoms: Run[][] = []
  for (let y = 0; y < h; y++) {
    const inside = y > 0 && y < h - 1
    tops.push(inside ? runs(y, 1) : [])
    bottoms.push(inside ? runs(y, -1) : [])
  }
  /** 直邊:標籤裡面(`dir` 那一側)比外面暗的比例 */
  const side = (x: number, y0: number, y1: number, dir: 1 | -1): number => {
    if (x < 1 || x > w - 2) return 0
    let n = 0
    for (let y = y0; y < y1; y++) if (hidden?.[y * w + x] || v[y * w + x - dir] - v[y * w + x + dir] >= STEP) n++
    return n / (y1 - y0)
  }
  /** 從 `x` 往標籤裡面走,第一條看得到的直邊 */
  const wall = (x: number, y0: number, y1: number, dir: 1 | -1): number | null => {
    for (let i = -2; i <= (y1 - y0) * REACH; i++) if (side(x + i * dir, y0, y1, dir) >= SIDE_MIN) return x + i * dir
    return null
  }
  /** 名稱被我們自己的標價蓋到、或緊貼著 = 可能只看到一截(「高階混沌石」剩「混沌石」)→ 不認 */
  const cut = (b: Box): boolean => {
    if (!hidden) return false
    const near = Math.round(b.h * 0.3)
    for (let y = b.y; y < b.y + b.h; y++) for (let x = Math.max(0, b.x - near); x < Math.min(w, b.x + b.w + near); x++) if (hidden[y * w + x]) return true
    return false
  }
  const out: Box[] = []
  for (let y = 1; y < h - minH; y++) for (const t of tops[y]) {
    if (out.some(o => y > o.y - maxH && y < o.y + o.h && t.x < o.x + o.w && o.x < t.r)) continue
    search: for (let b = y + minH; b <= Math.min(h - 2, y + maxH); b++) {
      for (const m of bottoms[b]) {
        const l = Math.max(t.x, m.x)
        const r = Math.min(t.r, m.r)
        if (r - l < (b - y) * 1.5) continue
        const x0 = wall(l, y + 3, b - 2, 1)
        const x1 = x0 == null ? null : wall(r - 1, y + 3, b - 2, -1)
        if (x0 == null || x1 == null || x1 - x0 < (b - y) * 1.5) continue
        const box = inkBox(img, { x: x0 + 2, y: y + 2, w: x1 - x0 - 3, h: b - y - 3 })
        if (!box) continue
        if (!cut(box)) out.push(box)
        break search
      }
    }
  }
  return out
}

/** 標籤範圍內,同一個顏色的字的外框;沒有明顯的字色 → null */
function inkBox (img: Bitmap, r: Box): Box | null {
  const { data, width, channels: c } = img
  const count = new Map<number, number>()
  const hist = new Uint32Array(256)
  const each = (fn: (o: number, x: number, y: number) => void) => { for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) fn((y * width + x) * c, x, y) }
  each(o => { hist[Math.max(data[o], data[o + 1], data[o + 2])]++ })
  let base = 0
  for (let n = 0; base < 255 && (n += hist[base]) < r.w * r.h * 0.3; base++);
  each(o => {
    if (Math.max(data[o], data[o + 1], data[o + 2]) < base + 45) return
    const key = (data[o] >> 2) << 12 | (data[o + 1] >> 2) << 6 | data[o + 2] >> 2
    count.set(key, (count.get(key) ?? 0) + 1)
  })
  let key = 0
  let top = 0
  for (const [q, n] of count) if (n > top) { top = n; key = q }
  const ink: [number, number, number] = [(key >> 12) * 4 + 2, (key >> 6 & 63) * 4 + 2, (key & 63) * 4 + 2]
  const rows = new Uint32Array(r.h)
  const cols = new Uint32Array(r.w)
  const floor = Math.max(...ink) - INK_NEAR * 2
  let near = 0
  let bright = 0
  each((o, x, y) => {
    if (Math.max(data[o], data[o + 1], data[o + 2]) >= floor) bright++
    if (Math.abs(data[o] - ink[0]) > INK_NEAR || Math.abs(data[o + 1] - ink[1]) > INK_NEAR || Math.abs(data[o + 2] - ink[2]) > INK_NEAR) return
    near++
    rows[y - r.y]++
    cols[x - r.x]++
  })
  if (near < bright * INK_SHARE || near < r.w * r.h * 0.02) return null
  const span = (a: Uint32Array, min: number): [number, number] => {
    let from = 0
    let to = a.length - 1
    while (from < to && a[from] < min) from++
    while (to > from && a[to] < min) to--
    return [from, to]
  }
  const [y0, y1] = span(rows, 2)
  const [x0, x1] = span(cols, 1)
  const box = { x: r.x + x0 - 1, y: r.y + y0 - 1, w: x1 - x0 + 3, h: y1 - y0 + 3, ink }
  return box.h >= r.h * 0.35 && box.h <= r.h * 0.85 && box.w >= box.h * 1.5 ? box : null
}

/**
 * 框內某一點「像字的程度」0–255:有字色的看跟字色差多少(透出來的水晶再亮也不算字),沒有的就是明度。
 * 字的邊緣是字色與底色的混合,離字色越遠越暗
 */
export function inkReader (img: Bitmap, b: Box): (o: number) => number {
  const { data } = img
  const ink = b.ink
  if (!ink) return o => (Math.max(data[o], data[o + 1], data[o + 2]) + Math.min(data[o], data[o + 1], data[o + 2])) >> 1
  const span = Math.max(...ink) * 0.6
  return o => Math.max(0, Math.round(255 * (1 - Math.max(Math.abs(data[o] - ink[0]), Math.abs(data[o + 1] - ink[1]), Math.abs(data[o + 2] - ink[2])) / span)))
}
