/**
 * PoE2 通貨標價:在遊戲畫面上找「一行字」的框(純函式,不靠 OCR)。
 * 為什麼不把整個畫面交給 WinRT OCR(2026-12-28 使用者實測):它會依整張圖猜文字傾斜角再轉正,地形 / 圖示的紋理讓它猜歪約 3 度,
 * 回傳的座標整片旋轉、每次不同(徽章跑版、閃爍、忽大忽小),夾在紋理裡的小字也常漏讀。
 * → 先自己找出字框,只把框裡的內容排在黑底上送去辨識(`buildAtlas`);位置一律用這裡的框,不用 OCR 的座標。
 * 做法:相鄰像素落差大的點(筆畫邊緣)連成塊 → 高度像字的塊依水平間距串成一行 → 太高的(圖示)、落單的、底色太花的丟掉。
 */

import { inkReader, labelRects } from './label-rects'
import { matchTiles, tileLines } from './panel-tiles'

export interface Bitmap { data: Uint8Array, width: number, height: number, channels: number }
/** `ink` = 字的顏色(只有 `label-rects.ts` 找到的框有) */
export interface Box { x: number, y: number, w: number, h: number, ink?: readonly [number, number, number] }

/** 筆畫邊緣的最小明度落差 */
export const EDGE_MIN = 40
/** 一次最多處理幾個框(滿地雜物時的上限) */
export const MAX_BOXES = 160
/** 字框上下緣至少這麼大比例接近底色 */
export const FLAT_MIN = 0.7
const FLAT_RANGE = 20
/** 上下緣各看幾列 */
const BAND = 2

/** 明度 =(最大 + 最小色版)/ 2:紅字配黑底、紅字配白底都有落差(只看最大色版的話紅與白一樣亮) */
function brightness (img: Bitmap): Uint8Array {
  const { data, channels: c } = img
  const n = img.width * img.height
  const out = new Uint8Array(n)
  for (let i = 0, o = 0; i < n; i++, o += c) {
    const a = data[o]
    const b = data[o + 1]
    const d = data[o + 2]
    const hi = a > b ? (a > d ? a : d) : (b > d ? b : d)
    const lo = a < b ? (a < d ? a : d) : (b < d ? b : d)
    out[i] = (hi + lo) >> 1
  }
  return out
}

/** `uiHeight` = 遊戲 client 高(字的大小跟著它);`masks` = 我們自己畫的徽章,略過 */
export function findTextBoxes (img: Bitmap, uiHeight: number, masks: readonly Box[] = [], blocked?: Box[]): Box[] {
  const { width: w, height: h } = img
  if (w < 8 || h < 8) return []
  const k = uiHeight / 1080
  const v = brightness(img)
  const edge = new Uint8Array(w * h)
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) {
      const dx = v[i + 1] - v[i - 1]
      const dy = v[i + w] - v[i - w]
      if (dx > EDGE_MIN || dx < -EDGE_MIN || dy > EDGE_MIN || dy < -EDGE_MIN) edge[i] = 1
    }
  }
  const hidden = masks.length ? new Uint8Array(w * h) : null
  for (const m of masks) {
    const x0 = Math.max(0, Math.floor(m.x))
    const x1 = Math.min(w, Math.ceil(m.x + m.w))
    for (let y = Math.max(0, Math.floor(m.y)); y < Math.min(h, Math.ceil(m.y + m.h)); y++) {
      edge.fill(0, y * w + x0, y * w + x1)
      hidden!.fill(1, y * w + x0, y * w + x1)
    }
  }

  // 交易所面板:逐格找名稱;格子範圍內的一般字框(圖示、框線雜訊)不要
  const tiles = matchTiles(v, w, h, k, hidden)
  // 標籤長方形找到的字:一般偵測已經完整找到的沿用,漏掉或只抓到一截的換掉(交易所面板沒有這種標籤,不必找)
  const found = linesOf(v, edge, w, h, k, masks, hidden)
  const meets = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  const extra = (tiles.length ? [] : labelRects(img, v, k, hidden)).filter(r => {
    const same = found.filter(b => meets(b, r) && b.h < r.h * 1.5)
    return Math.max(0, ...same.map(b => b.x + b.w)) - Math.min(w, ...same.map(b => b.x)) < r.w * 0.85
  })
  const lines = found.filter(b => !extra.some(r => meets(b, r))).concat(extra)
  if (!tiles.length) return lines.sort(byPlace).slice(0, MAX_BOXES)
  const inTile = (b: Box) => tiles.some(t => b.x < t.x + t.w && t.x < b.x + b.w && b.y + b.h / 2 > t.y - 4 && b.y + b.h / 2 < t.y + t.h + 4)
  // 面板範圍內、開頭沒對齊任何一欄名稱的 = 分類標題(「維里西姆」跟物品同名,不能標價)
  const top = Math.min(...tiles.map(t => t.y)) - tiles[0].h * 1.6
  const bottom = Math.max(...tiles.map(t => t.y)) + tiles[0].h * 2.6
  const left = Math.min(...tiles.map(t => t.x))
  const right = Math.max(...tiles.map(t => t.x + t.w))
  const header = (b: Box) => b.y > top && b.y < bottom && b.x + b.w > left && b.x < right &&
    !tiles.some(t => Math.abs(b.x - (t.x + t.h * 1.08)) < t.h * 0.2)
  return tiles.flatMap(t => tileLines(v, w, h, t, hidden, blocked)).concat(lines.filter(b => !inTile(b) && !header(b))).sort(byPlace).slice(0, MAX_BOXES)
}

const byPlace = (a: Box, b: Box): number => a.y - b.y || a.x - b.x

function linesOf (
  v: Uint8Array, edge: Uint8Array, w: number, h: number, k: number, masks: readonly Box[], hidden: Uint8Array | null
): Box[] {
  // ---- 邊緣點連成塊(8 方向) ----
  const seedH = Math.max(6, 10 * k)
  const maxH = 36 * k
  const glyphs: Box[] = []
  const stack = new Int32Array(w * h)
  for (let s = 0; s < edge.length; s++) {
    if (edge[s] !== 1) continue
    let top = 0
    stack[top++] = s
    edge[s] = 2
    let x0 = w; let x1 = 0; let y0 = h; let y1 = 0; let n = 0
    while (top) {
      const p = stack[--top]
      const px = p % w
      const py = (p - px) / w
      n++
      if (px < x0) x0 = px
      if (px > x1) x1 = px
      if (py < y0) y0 = py
      if (py > y1) y1 = py
      for (let yy = -w; yy <= w; yy += w) for (let xx = -1; xx <= 1; xx++) {
        const q = p + yy + xx
        if (edge[q] === 1) { edge[q] = 2; stack[top++] = q }
      }
    }
    const gh = y1 - y0 + 1
    // 字的一部分(點、橫)可以很矮;太高 = 圖示 / 邊框,太寬的橫線 = 邊框
    if (n < 4 || gh > maxH || (gh < 4 && x1 - x0 > 24 * k)) continue
    glyphs.push({ x: x0, y: y0, w: x1 - x0 + 1, h: gh })
  }
  if (glyphs.length > 20000) return []

  // ---- 字高的塊串成一行;比字矮的零件(點、橫、小符號)之後再收進去 ----
  glyphs.sort((a, b) => a.x - b.x)
  interface Line { x: number, y: number, r: number, b: number }
  const small = glyphs.filter(g => g.h < seedH)
  /** `grow` = 併進一塊之後最多可以比原本高多少 */
  const chain = (grow: number): Line[] => {
    const lines: Line[] = []
    for (const g of glyphs) {
      if (g.h < seedH) continue
      let best = -1
      let bestGap = Infinity
      for (let i = lines.length - 1; i >= 0; i--) {
        const l = lines[i]
        const lh = l.b - l.y
        const tall = Math.max(lh, g.h)
        const gap = g.x - l.r
        if (gap > tall * 0.9 || gap < -maxH * 3 || tall > Math.min(lh, g.h) * 1.6) continue
        if (Math.min(l.b, g.y + g.h) - Math.max(l.y, g.y) < Math.min(lh, g.h) * 0.6) continue
        // 併進來之後不能比一行字還高
        if (Math.max(l.b, g.y + g.h) - Math.min(l.y, g.y) > Math.min(maxH, tall * grow)) continue
        if (gap < bestGap) { best = i; bestGap = gap }
      }
      if (best < 0) lines.push({ x: g.x, y: g.y, r: g.x + g.w, b: g.y + g.h })
      else {
        const l = lines[best]
        l.x = Math.min(l.x, g.x)
        l.r = Math.max(l.r, g.x + g.w)
        l.y = Math.min(l.y, g.y)
        l.b = Math.max(l.b, g.y + g.h)
      }
    }
    for (const g of small) {
      for (const l of lines) {
        const lh = l.b - l.y
        if (g.y < l.y - 2 || g.y + g.h > l.b + 2 || g.x > l.r + lh * 0.5 || g.x + g.w < l.x - lh * 0.5) continue
        l.x = Math.min(l.x, g.x)
        l.r = Math.max(l.r, g.x + g.w)
        break
      }
    }
    return lines
  }

  const out: Box[] = []
  const minLine = 10 * k
  /**
   * 標籤 / 面板的字上下都有一條乾淨的底;圖示、地形沒有 → 逐欄看緊貼字框上下緣的幾列像不像底色,
   * 不像的欄切掉,剩下的兩側各自再看。(不看字的內部:「增」「豪」筆畫太密,幾乎沒有底色)
   */
  const emit = (l: Line, depth: number): void => {
    const bw = l.r - l.x
    const bh = l.b - l.y
    if (bh < minLine || bw < bh * 1.5) return
    // 中間空了一個字以上 = 兩段不同的字(交易所面板相鄰兩格被框線殘邊串在一起)→ 切開各自看
    for (let x = l.x, blank = 0; x < l.r; x++) {
      let any = false
      for (let y = l.y; y < l.b && !any; y++) any = edge[y * w + x] !== 0
      if (!any) { blank++; continue }
      if (blank > bh * 1.2) {
        emit({ ...l, r: x - blank }, depth)
        emit({ ...l, x }, depth)
        return
      }
      blank = 0
    }
    const rows: number[] = []
    for (let i = 1; i <= BAND; i++) for (const y of [l.y - 1 - i, l.b + i]) if (y >= 0 && y < h) rows.push(y)
    const level = background(v, w, l.x, bw, rows)
    // 半透明標籤:背後的光 / 地形會透出來 → 容許範圍 = 字與底落差的四成
    const range = Math.max(FLAT_RANGE, 0.4 * contrast(v, w, l.x, l.y, bw, bh, level))
    const ok = new Uint8Array(bw)
    const half = Math.max(2, Math.round(bh * 0.35))
    const near = new Uint8Array(bw)
    const mid = (l.y + (bh >> 1)) * w + l.x
    // 徽章在名稱上下(只蓋到上下緣)→ 當成底色;徽章就在這一行裡(名稱右側)→ 那幾欄不是名稱,一定切開
    for (let x = 0; x < bw; x++) if (!hidden?.[mid + x]) for (const y of rows) if (Math.abs(v[y * w + l.x + x] - level) <= range || hidden?.[y * w + l.x + x]) near[x]++
    for (let x = 0; x < bw; x++) {
      let n = 0
      let c = 0
      for (let i = Math.max(0, x - half); i <= Math.min(bw - 1, x + half); i++) { n += near[i]; c += rows.length }
      if (n >= c * FLAT_MIN && !hidden?.[mid + x]) ok[x] = 1
    }
    let from = 0
    let len = 0
    for (let x = 0, s = -1; x <= bw; x++) {
      if (x < bw && ok[x]) { if (s < 0) s = x } else if (s >= 0) {
        if (x - s > len) { from = s; len = x - s }
        s = -1
      }
    }
    if (len >= bh * 1.5) {
      // 兩端收到有筆畫的地方
      let a = l.x + from
      let b = a + len
      const hasEdge = (x: number) => { for (let y = l.y; y < l.b; y++) if (edge[y * w + x]) return true; return false }
      // 平滑會讓範圍多吃到標籤外幾個像素的地形 → 上下緣不像底色的欄先退掉
      const plain = (x: number) => near[x - l.x] * 2 >= rows.length
      while (a < b && (!plain(a) || !hasEdge(a))) a++
      while (b > a && (!plain(b - 1) || !hasEdge(b - 1))) b--
      // 標籤的直框線(整條都是邊緣,跟字之間有空隙)→ 去掉;框線外面是地形,不必再查有沒有被切
      const full = (x: number) => { let n = 0; for (let y = l.y; y < l.b; y++) n += edge[y * w + x] ? 1 : 0; return n >= bh * 0.85 }
      const inner = (from: number, dir: 1 | -1): number | null => {
        for (let i = 0; i < bh * 0.6; i++) {
          if (!full(from + dir * i)) continue
          let x = from + dir * i
          while (full(x) || full(x + dir)) x += dir
          x += dir
          let blank = 0
          while (blank < bh * 2 && !hasEdge(x + dir * blank)) blank++
          return blank >= bh * 0.12 ? x + dir * blank : null
        }
        return null
      }
      const left = inner(a, 1)
      const right = inner(b - 1, -1)
      if (left != null && left < b) a = left
      if (right != null && right >= a) b = right + 1
      // 緊貼著還有筆畫 / 我們自己的徽章 = 名稱只看到一截(「高階混沌石」剩「混沌石」)→ 寧可不認
      const touch = Math.max(2, Math.round(bh * 0.14))
      const lineMasks = masks.filter(m => m.y < l.b - bh * 0.25 && m.y + m.h > l.y + bh * 0.25)
      const cutAt = (x: number, dir: 1 | -1, bordered: boolean): boolean => {
        if (!bordered) for (let i = 1; i <= touch; i++) if (x + dir * i > l.x && x + dir * i < l.r - 1 && hasEdge(x + dir * i)) return true
        return lineMasks.some(m => m.x < x + bh * 0.3 && m.x + m.w > x - bh * 0.3)
      }
      /**
       * 碰到的是標籤外的一小塊地形 → 只丟那一塊;回傳名稱真正的邊。那一塊要有兩成以上的欄上下緣不像底色才算地形 ——
       * 被蓋住半截的名稱(「階混沌石」)每一欄都還在標籤的底上,不能丟掉「階」變成「混沌石」→ null = 整個不認
       */
      const beforeGap = (x: number, dir: 1 | -1, oddMin = 0.2): number | null => {
        for (let i = 0, blank = 0, odd = 0; i < bh * 1.3; i++) {
          if (near[x - dir * i - l.x] < rows.length) odd++
          if (hasEdge(x - dir * i)) {
            if (blank >= bh * 0.12 && odd >= i * oddMin) return x - dir * i
            blank = 0
          } else blank++
        }
        return null
      }
      // 沒碰到邊、但頭尾掛著一塊地形(多半是標籤框外的暗處)→ 一樣丟掉;條件嚴一點,免得把透著火光的字當地形
      if (left == null) a = beforeGap(a, -1, 0.35) ?? a
      if (right == null) b = (beforeGap(b - 1, 1, 0.35) ?? b - 1) + 1
      let cut = false
      if (cutAt(a, -1, left != null)) { const x = beforeGap(a, -1); if (x == null) cut = true; else a = x }
      if (cutAt(b - 1, 1, right != null)) { const x = beforeGap(b - 1, 1); if (x == null) cut = true; else b = x + 1 }
      if (!cut && b - a >= bh * 1.5 && b - a <= bh * 34) out.push({ x: a, y: l.y, w: b - a, h: bh })
    }
    if (depth < 3 && len < bw - bh) {
      if (len === 0) return
      emit({ ...l, r: l.x + from }, depth + 1)
      emit({ ...l, x: l.x + from + len }, depth + 1)
    }
  }
  for (const l of chain(1.3)) emit(l, 0)
  // 相鄰兩個標籤高低錯開幾個像素(「富豪石」右邊緊貼「507 金幣」)會串成同一行,上下緣不整齊 → 整行被丟掉。
  // 再用嚴格的高度串一次,只補第一次沒找到的地方
  const first = out.splice(0)
  for (const l of chain(1.12)) emit(l, 0)
  const all = first.concat(out.filter(b => !first.some(f => b.x < f.x + f.w + b.h * 0.3 && f.x < b.x + b.w + b.h * 0.3 && b.y < f.y + f.h && f.y < b.y + b.h)))
  return all.flatMap(b => splitLabels(v, w, b))
}

/** 一樣高又緊貼的兩個標籤(「富豪石」「507 金幣」)會變成一框:標籤之間至少空半個字,字與字、數量與名稱之間都比這小 → 切開 */
function splitLabels (v: Uint8Array, w: number, b: Box): Box[] {
  const hist = new Uint32Array(256)
  for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) hist[v[y * w + x]]++
  const at = (share: number) => { let c = 0; for (let n = 0; n < 256; n++) if ((c += hist[n]) >= b.w * b.h * share) return n; return 255 }
  const base = at(0.3)
  const ink = at(0.93)
  if (ink - base < 50) return [b]
  const min = (base + ink) / 2
  const tall = (x0: number, x1: number): number => {
    const lit = (y: number) => { for (let x = x0; x <= x1; x++) if (v[y * w + x] >= min) return true; return false }
    let y0 = b.y
    let y1 = b.y + b.h - 1
    while (y0 < y1 && !lit(y0)) y0++
    while (y1 > y0 && !lit(y1)) y1--
    return y1 - y0 + 1
  }
  /** 全形左括號前面本來就空半個字(「寶石(等級16)」):很窄、跟中文字一樣高(數字只有八成高) */
  const bracket = (x: number, x0: number, x1: number): boolean => {
    let e = x
    while (e + 1 < b.x + b.w) { let lit = false; for (let y = b.y; y < b.y + b.h && !lit; y++) lit = v[y * w + e + 1] >= min; if (!lit) break; e++ }
    return e - x + 1 <= b.h * 0.42 && tall(x, e) >= tall(x0, x1) * 0.88
  }
  const out: Box[] = []
  let from = b.x
  let last = b.x - 1
  for (let x = b.x; x < b.x + b.w; x++) {
    let lit = false
    for (let y = b.y; y < b.y + b.h && !lit; y++) lit = v[y * w + x] >= min
    if (!lit) continue
    // 兩邊都要像一個名稱(至少一個半字寬),免得把單一個字切出來
    if (x - last - 1 >= b.h * 0.5 && last - from >= b.h * 1.5 && b.x + b.w - x >= b.h * 1.5 && !bracket(x, from, last)) {
      out.push({ ...b, x: from, w: last + 1 - from })
      from = x
    }
    last = x
  }
  out.push({ ...b, x: from, w: b.x + b.w - from })
  if (out.length === 1) return out
  // 高低錯開的串在一起時整框比字高 → 各自收緊到有字的列
  return out.map(p => {
    const lit = (y: number) => { let n = 0; for (let x = p.x; x < p.x + p.w; x++) if (v[y * w + x] >= min) n++; return n >= 2 }
    let y0 = p.y
    let y1 = p.y + p.h
    while (y0 < y1 - 4 && !lit(y0)) y0++
    while (y1 > y0 + 4 && !lit(y1 - 1)) y1--
    y0 = Math.max(p.y, y0 - 1)
    y1 = Math.min(p.y + p.h, y1 + 1)
    return { ...p, y: y0, h: y1 - y0 }
  })
}

/** 框內最亮 / 最暗的 5% 與底色的落差(取大的;深色字配亮底也成立) */
function contrast (v: Uint8Array, w: number, x: number, y: number, bw: number, bh: number, level: number): number {
  const hist = new Uint32Array(256)
  for (let yy = y; yy < y + bh; yy++) for (let xx = x; xx < x + bw; xx++) hist[v[yy * w + xx]]++
  const need = bw * bh * 0.05
  let hi = 255
  for (let n = 0; hi > 0 && (n += hist[hi]) < need; hi--);
  let lo = 0
  for (let n = 0; lo < 255 && (n += hist[lo]) < need; lo++);
  return Math.max(hi - level, level - lo)
}

/** 這幾列裡最常見的亮度(±FLAT_RANGE 的窗) */
function background (v: Uint8Array, w: number, x: number, bw: number, rows: readonly number[]): number {
  const hist = new Uint32Array(256)
  for (const y of rows) for (let xx = x; xx < x + bw; xx++) hist[v[y * w + xx]]++
  const span = FLAT_RANGE * 2 + 1
  let sum = 0
  for (let i = 0; i < span; i++) sum += hist[i]
  let best = sum
  let level = FLAT_RANGE
  for (let i = span; i < 256; i++) {
    sum += hist[i] - hist[i - span]
    if (sum > best) { best = sum; level = i - FLAT_RANGE }
  }
  return level
}

// ---------------- 同一個標籤的指紋:看過就不再辨識 ----------------

const SIG_H = 16
/** 每次比對看幾欄(半個字寬):整段平均會把只差一個數字的「等級 16」「等級 17」當成一樣 */
const SIG_WIN = 8
export interface TextSignature { w: number, data: Uint8Array }

/** 框內明度縮成高 16、寬依比例,拉滿對比、壓掉底色 */
export function textSignature (img: Bitmap, b: Box): TextSignature {
  const w = Math.max(SIG_WIN, Math.round(SIG_H * b.w / b.h))
  const { channels: c, width } = img
  const read = inkReader(img, b)
  const n = 4
  const sum = new Float64Array(w * SIG_H)
  for (let gy = 0; gy < SIG_H; gy++) for (let gx = 0; gx < w; gx++) {
    let t = 0
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = b.x + Math.min(b.w - 1, Math.floor((gx + (i + 0.5) / n) * b.w / w))
      const y = b.y + Math.min(b.h - 1, Math.floor((gy + (j + 0.5) / n) * b.h / SIG_H))
      t += read((y * width + x) * c)
    }
    sum[gy * w + gx] = t / (n * n)
  }
  const order = Float64Array.from(sum).sort()
  const lo = order[Math.floor(order.length * 0.1)]
  const span = Math.max(1, order[Math.floor(order.length * 0.98)] - lo)
  // 半透明標籤背後的火光 / 地形會透出來 → 壓掉暗的一半,只留字的樣子
  return { w, data: Uint8Array.from(sum, v => Math.round(255 * Math.min(1, Math.max(0, ((v - lo) / span - 0.35) / 0.4)))) }
}

/**
 * 差異上限(2026-12-28 使用者截圖實測,取差最多的半個字寬):同名、背後有火光閃動 ≤ 59;不同名稱 ≥ 93;
 * 只差等級數字最低 39 → 帶數字(或還沒讀懂)的一律用嚴的,超過就重新辨識,不能沿用別的等級
 */
export const SAME_MAX = 65
export const SAME_DIGITS_MAX = 25

/** 是不是同一段字(左右差一欄以內都試) */
export function sameText (a: TextSignature, b: TextSignature, max = SAME_MAX): boolean {
  if (Math.abs(a.w - b.w) > 2) return false
  const w = Math.min(a.w, b.w)
  for (const shift of [0, -1, 1]) {
    let ok = true
    for (let x0 = 0; ok && x0 + SIG_WIN <= w; x0 += 2) {
      let d = 0
      let n = 0
      for (let x = x0; x < x0 + SIG_WIN; x++) {
        if (x + shift < 0 || x + shift >= b.w) continue
        n += SIG_H
        for (let y = 0; y < SIG_H; y++) d += Math.abs(a.data[y * a.w + x] - b.data[y * b.w + x + shift])
      }
      ok = d <= max * n
    }
    if (ok) return true
  }
  return false
}

// ---------------- 拼圖:一框一列,黑底 ----------------

const ATLAS_MARGIN = 16
const atlasPad = (b: Box): number => Math.max(2, Math.round(b.h * 0.12))

export interface Atlas { image: Bitmap, /** 每框在拼圖上的範圍(含留白) */ cells: Box[] }

/** 每框四周多取一點原圖,列與列之間留一整行黑底;每框各自轉成黑底白字(過濾器的底色 / 字色什麼都有) */
export function buildAtlas (img: Bitmap, boxes: readonly Box[]): Atlas {
  const pad = atlasPad
  const margin = ATLAS_MARGIN
  const width = Math.max(64, ...boxes.map(b => b.w + pad(b) * 2 + margin * 2))
  const cells: Box[] = []
  let y = margin
  for (const b of boxes) {
    const h = b.h + pad(b) * 2
    const gap = Math.max(12, b.h) & ~1
    cells.push({ x: 0, y: y - gap / 2, w: width, h: h + gap })
    y += h + gap
  }
  const height = y + margin
  const c = 4
  const data = new Uint8Array(width * height * c)
  for (let i = 3; i < data.length; i += 4) data[i] = 255
  boxes.forEach((b, n) => {
    const p = pad(b)
    const gap = Math.max(12, b.h) & ~1
    const top = cells[n].y + gap / 2
    const read = inkReader(img, b)
    const at = (x: number, y: number) => {
      const o = (Math.min(img.height - 1, Math.max(0, y)) * img.width + Math.min(img.width - 1, Math.max(0, x))) * img.channels
      return read(o)
    }
    // 底色 = 上下緣最常見的明度;字 = 離底色最遠的那一側
    const hist = new Uint32Array(256)
    for (let x = b.x; x < b.x + b.w; x++) for (const y of [b.y - 3, b.y - 2, b.y + b.h + 1, b.y + b.h + 2]) hist[at(x, y)]++
    let level = 0
    for (let i = 0, best = -1; i < 256; i++) {
      let n2 = 0
      for (let j = Math.max(0, i - 8); j <= Math.min(255, i + 8); j++) n2 += hist[j]
      if (n2 > best) { best = n2; level = i }
    }
    const inside = new Uint32Array(256)
    for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) inside[at(x, y)]++
    const need = b.w * b.h * 0.04
    let hi = 255
    for (let t = 0; hi > 0 && (t += inside[hi]) < need; hi--);
    let lo = 0
    for (let t = 0; lo < 255 && (t += inside[lo]) < need; lo++);
    const sign = hi - level >= level - lo ? 1 : -1
    const span = Math.max(24, sign > 0 ? hi - level : level - lo)
    for (let yy = -p; yy < b.h + p; yy++) {
      for (let xx = -p; xx < b.w + p; xx++) {
        // 暗的兩成壓成黑:半透明標籤透出來的地形不留給 OCR
        const t = (at(b.x + xx, b.y + yy) - level) * sign / span
        const g = Math.round(Math.min(1, Math.max(0, (t - 0.2) / 0.7)) * 255)
        const d = ((top + p + yy) * width + margin + p + xx) * c
        data[d] = data[d + 1] = data[d + 2] = g
      }
    }
  })
  return { image: { data, width, height, channels: c }, cells }
}

/**
 * 拼圖上每一框像不像真的標籤:字的上下緣幾乎沒有雜點、筆畫夠亮。
 * 2026-12-28 使用者 6 張截圖實測:真標籤雜點 ≤ 3.6%、亮筆畫 ≥ 12%;地形雜訊多半雜點 > 5% 或亮筆畫 < 10%。
 * 雜訊跟標籤排在同一張圖上會讓 OCR 把旁邊的標籤也讀錯(「富豪石」單獨讀正確,混著石頭紋理就讀錯)→ 要分開送
 */
export function cleanCells (atlas: Atlas, boxes: readonly Box[]): boolean[] {
  const { data, width, channels } = atlas.image
  return boxes.map((b, i) => {
    // 有標籤外框、又有固定字色 = 一定是標籤
    if (b.ink) return true
    const p = atlasPad(b)
    const top = atlas.cells[i].y + (Math.max(12, b.h) & ~1) / 2
    let bright = 0
    let dirt = 0
    for (let y = 0; y < b.h + p * 2; y++) {
      const band = y < p || y >= b.h + p
      for (let x = 0; x < b.w; x++) {
        const g = data[((top + y) * width + ATLAS_MARGIN + p + x) * channels]
        if (band) { if (g > 60) dirt++ } else if (g > 200) bright++
      }
    }
    return dirt <= 0.045 * b.w * p * 2 && bright >= 0.1 * b.w * b.h
  })
}

/** 一框讀到的文字;`from` / `to` = 名稱在框內的左右緣比例(框的左邊有時多帶到一點圖示) */
export interface AtlasText { text: string, from: number, to: number }

/** OCR 的字(拼圖座標)→ 每框的文字:看字的中心落在哪一列、由左而右接起來(不管 OCR 怎麼分行) */
export function readAtlas (cells: readonly Box[], boxes: readonly Box[], words: ReadonlyArray<Box & { text: string }>): AtlasText[] {
  const out: Array<Array<Box & { text: string }>> = cells.map(() => [])
  for (const w of words) {
    const cy = w.y + w.h / 2
    const i = cells.findIndex(c => cy >= c.y && cy < c.y + c.h)
    if (i >= 0) out[i].push(w)
  }
  return out.map((ws, i) => {
    ws.sort((a, b) => a.x - b.x)
    // 有中文就只看中文字(圖示雜訊常被讀成一兩個英文字母)
    const cjk = ws.filter(w => /[㐀-鿿]/.test(w.text))
    const named = cjk.length ? cjk : ws.filter(w => /[A-Za-z]/.test(w.text))
    const left = ATLAS_MARGIN + atlasPad(boxes[i])
    const at = (x: number) => Math.min(1, Math.max(0, (x - left) / boxes[i].w))
    return {
      text: ws.map(w => w.text).join(' '),
      from: named.length ? at(named[0].x) : 0,
      to: named.length ? Math.max(at(named[named.length - 1].x + named[named.length - 1].w), at(ws[ws.length - 1].x + ws[ws.length - 1].w)) : 1
    }
  })
}
