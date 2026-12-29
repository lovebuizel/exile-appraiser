/**
 * PoE2 通貨交易所 NPC 面板:先找出每一格(圖示 + 名稱的長方形),再在格子裡找一到兩行亮字(純函式)。
 * 為什麼不用一般的字框偵測:名稱太長會換行,第一行頂到格子上框線、第二行壓到下框線,字和框線連成一塊;左邊的圖示也常被串進來。
 */
import type { Box } from './text-boxes'

/** 1080 高時的格寬 / 格高;介面跟畫面高度等比縮放(1080 / 1440 截圖量到的) */
const TILE_W = 215.3
const TILE_H = 39.8
/** 左框到隔壁格左框 */
const TILE_PITCH = 222.8
/** 上框到下一列上框 */
const ROW_PITCH = 47.25
/** 一條邊至少這麼多比例看得到框線 */
const SIDE_MIN = 0.6

/**
 * 格子大小已知,拿長方形直接比四個邊。每格各自成立,不靠別格推算,所以分類之間間隔不一樣、只剩一兩格也找得到。
 * `hidden`(我們自己的徽章常壓在下框線上)不算看不到,只從分母扣掉。
 */
export function matchTiles (v: Uint8Array, w: number, h: number, k: number, hidden: Uint8Array | null): Box[] {
  const tw = Math.round(TILE_W * k)
  const th = Math.round(TILE_H * k)
  if (w < tw + 6 || h < th + 6) return []
  // 橫線:亮度往同一方向跳的點(往亮、往暗分開算,雜訊才不會湊成一條);左右每 2 點取 1 點,省時間
  const half = (w >> 1) + 1
  const up = new Int32Array(half)
  const down = new Int32Array(half)
  const hid = new Int32Array(half)
  const span = (tw - 8) >> 1
  /** 這一列從 x(偶數)開始有一整條橫線 → 1 */
  const line = new Uint8Array(w * h)
  let any = false
  for (let y = 1; y < h - 1; y++) {
    let u = 0
    let d = 0
    let m = 0
    for (let q = 1, i = y * w; q < half; q++, i += 2) {
      if (hidden && hidden[i]) m++
      else {
        const g = v[i + w] - v[i - w]
        if (g >= 5) u++
        else if (g <= -5) d++
      }
      up[q] = u
      down[q] = d
      hid[q] = m
    }
    if (u < span * 0.3 && d < span * 0.3) continue
    for (let x = 0; x + tw < w; x += 2) {
      const a = (x >> 1) + 2
      const b = a + span
      const n = span - (hid[b] - hid[a])
      if (n >= span * 0.5 && Math.max(up[b] - up[a], down[b] - down[a]) >= n * SIDE_MIN) { line[y * w + x] = 1; any = true }
    }
  }
  if (!any) return []
  /** 直邊:這一欄(x)從 y 往下一格高,看得到框線的比例;同一列的結果記住(相鄰起點會重複問同一欄) */
  const memo = new Float32Array(w)
  const bar = (x: number, y: number): number => {
    if (memo[x] >= 0) return memo[x]
    let up = 0
    let down = 0
    let n = 0
    for (let j = 4; j < th - 4; j++) {
      const i = (y + j) * w + x
      if (hidden?.[i]) continue
      n++
      const d = v[i + 1] - v[i - 1]
      if (d >= 5) up++
      else if (d <= -5) down++
    }
    return memo[x] = n >= th * 0.4 ? Math.max(up, down) / n : 0
  }
  /** 容許偏 3 px;偏掉的扣一點:同一格好幾個起點都成立時取最正的 */
  const side = (x: number, y: number): number => {
    let best = 0
    for (let c = Math.max(1, x - 3); c <= Math.min(w - 2, x + 3); c++) best = Math.max(best, bar(c, y) - Math.abs(c - x) * 0.02)
    return best
  }
  const found: Array<Box & { score: number }> = []
  for (let y = 1; y + th + 2 < h; y++) for (let x = 0, fresh = false; x + tw < w; x += 2) {
    if (!line[y * w + x]) continue
    if (!fresh) { memo.fill(-1); fresh = true }
    let bottom = false
    for (let d = -3; d <= 3 && !bottom; d++) bottom = y + th + d < h && line[(y + th + d) * w + x] === 1
    if (!bottom) continue
    const l = side(x, y)
    if (l < SIDE_MIN) continue
    const r = side(x + tw, y)
    if (r < SIDE_MIN) continue
    found.push({ x, y, w: tw, h: th, score: l + r })
  }
  found.sort((a, b) => b.score - a.score)
  const out: Box[] = []
  for (const { x, y } of found) if (!out.some(o => Math.abs(o.x - x) < tw * 0.9 && Math.abs(o.y - y) < th * 0.9)) out.push({ x, y, w: tw, h: th })
  // 每一欄的間隔固定:對不齊多數格子的(分類標題的底紋)不算
  const pitch = TILE_PITCH * k
  const off = (a: number, b: number) => { const d = Math.abs(a - b) % pitch; return Math.min(d, pitch - d) }
  const votes = out.map(o => out.filter(p => off(o.x, p.x) <= 5).length)
  const lead = out[votes.indexOf(Math.max(...votes))]
  if (!lead) return []
  const grid = out.filter(o => off(o.x, lead.x) <= 5)
  // 真的面板至少有兩格緊鄰(同一列隔壁、或上下一列);散落的長方形(地上標籤、別的視窗)不能當面板
  const close = grid.filter(o => grid.some(p =>
    (Math.abs(o.y - p.y) <= 4 && Math.abs(Math.abs(o.x - p.x) - pitch) <= 6) ||
    (Math.abs(o.x - p.x) <= 5 && Math.abs(Math.abs(o.y - p.y) - ROW_PITCH * k) <= 4)))
  return close.length ? grid : []
}

/** 一格裡的名稱:一或兩行字框(由上而下)。`v` = 明度;`hidden` = 我們自己的徽章;被徽章蓋到一截而不能讀的行放進 `blocked` */
export function tileLines (v: Uint8Array, w: number, h: number, t: Box, hidden: Uint8Array | null, blocked?: Box[]): Box[] {
  // 圖示 = 左邊的正方形;右緣留給框線
  const x0 = t.x + Math.round(t.h * 1.02)
  const x1 = Math.min(w, t.x + t.w - 3)
  // 換行名稱上下都會超出格子一點
  const y0 = Math.max(0, t.y - 2)
  const y1 = Math.min(h, t.y + t.h + 5)
  if (x1 - x0 < 10) return []
  const hist = new Uint32Array(256)
  let n = 0
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (!hidden?.[y * w + x]) { hist[v[y * w + x]]++; n++ }
  if (!n) return []
  let top = 255
  for (let c = 0; top > 0 && (c += hist[top]) < n * 0.012; top--);
  let base = 0
  for (let c = 0; base < 255 && (c += hist[base]) < n * 0.4; base++);
  if (top - base < 60) return []
  const ink = base + (top - base) * 0.5
  const on = (x: number, y: number) => v[y * w + x] >= ink && !hidden?.[y * w + x]

  // 逐列數亮點 → 連續有亮點的列 = 一行
  const rows: Array<[number, number]> = []
  for (let y = y0, s = -1; y <= y1; y++) {
    let c = 0
    if (y < y1) for (let x = x0; x < x1; x++) if (on(x, y)) c++
    if (c >= 2) { if (s < 0) s = y } else if (s >= 0) {
      // 筆畫中間空一兩列(「二」「三」)不算分行
      const last = rows[rows.length - 1]
      if (last && s - last[1] <= 2 && y - last[0] <= t.h * 0.6) last[1] = y
      else rows.push([s, y])
      s = -1
    }
  }
  const out: Box[] = []
  for (const [a, b] of rows) {
    const lh = b - a
    if (lh < t.h * 0.25 || lh > t.h * 0.68) continue
    let l = -1
    let r = -1
    for (let x = x0; x < x1; x++) {
      let any = false
      for (let y = a; y < b && !any; y++) any = on(x, y)
      if (!any) continue
      // 名稱後面隔很遠的東西(數量、星號)不要
      if (l >= 0 && x - r > lh * 1.3) break
      if (l < 0) l = x
      r = x
    }
    if (l < 0 || r - l < lh * 0.5) continue
    // 緊貼著我們自己的徽章 = 可能只看到一截 → 不認
    const near = Math.max(2, Math.round(lh * 0.12))
    let cut = false
    if (hidden) for (let y = a; y < b && !cut; y++) for (let i = 1; i <= near && !cut; i++) cut = !!hidden[y * w + Math.max(0, l - i)] || !!hidden[y * w + Math.min(w - 1, r + i)]
    ;(cut ? blocked : out)?.push({ x: l - 1, y: a - 1, w: r - l + 3, h: lh + 2 })
  }
  return out.slice(0, 2)
}
