/**
 * PoE2 通貨標價的排版(純函式,`renderer/test/label-price.test.ts` 測):OCR 列(client 實體像素)→ 徽章位置(CSS px)。
 * 地上掉落物:名稱右側(右邊放不下改左側);NPC 面板:名稱正下方、靠左對齊。
 */
import { isExchangePanel, matchLabel, type LabelIndex, type LabelLine } from '@exile-appraiser/core/exchange'

export interface LabelSpot {
  key: string
  refName: string
  approx: boolean
  place: 'right' | 'left' | 'below'
  /** `right` / `below` = 徽章左緣;`left` = 徽章右緣 */
  x: number
  /** `below` = 徽章上緣;其他 = 徽章中線 */
  y: number
  fontSize: number
  /** NPC 面板裡的(認得但沒有價格時也要標,讓人分得出是沒行情還是沒認出來) */
  panel: boolean
}

export const LABEL_FONT_MIN = 11
export const LABEL_FONT_MAX = 28

export function layoutLabels (
  rows: ReadonlyArray<LabelLine & { tail?: Omit<LabelLine, 'text'>, tight?: boolean, side?: 'right' | 'left' | 'below' | 'above' }>, index: LabelIndex, client: { w: number, h: number }, viewport: { w: number, h: number }
): LabelSpot[] {
  if (!(client.w > 0 && client.h > 0)) return []
  const sx = viewport.w / client.w
  const sy = viewport.h / client.h
  const hits = rows.flatMap(row => {
    const m = matchLabel(row.text, index)
    return m ? [{ row, m }] : []
  })
  const panel = isExchangePanel(hits.map(h => h.row))
  // 字級統一:字框高度隨筆畫差一兩個像素,各算各的會忽大忽小。面板全部同一級;地上差不多大的也用同一級
  const heights = hits.map(h => h.row.h).sort((a, b) => a - b)
  const median = heights[heights.length >> 1]
  /** 面板同一欄的左緣對齊到同一條線(取最常見的 = 中位數) */
  const columnX = (x: number) => {
    const near = hits.map(h => h.row.x).filter(v => Math.abs(v - x) <= median).sort((a, b) => a - b)
    return near[near.length >> 1]
  }
  return hits.map(({ row, m }) => {
    const h = (panel || Math.abs(row.h / median - 1) < 0.25 ? median : row.h) * sy
    const fontSize = Math.round(Math.min(LABEL_FONT_MAX, Math.max(LABEL_FONT_MIN, h * (panel ? 0.68 : 0.85))))
    const base = { key: `${m.refName}@${Math.round(row.x)},${Math.round(row.y)}`, refName: m.refName, approx: m.approx, fontSize, panel }
    // 至少留 6 px:徽章的遮罩會外擴 3 px,太近會遮到名稱,下一次就讀不到
    // 面板:名稱換行 → 第二行後面的空位;正下方緊接著別的字 → 名稱右側
    const end = row.tail ?? (row.tight ? row : null)
    if (panel && end) return { ...base, place: 'right' as const, x: (end.x + end.w) * sx + Math.max(8, h * 0.4), y: (row.y + row.h / 2) * sy + (row.tail ? h * 1.36 : 0) }
    if (panel) return { ...base, place: 'below' as const, x: columnX(row.x) * sx, y: (row.y + row.h / 2) * sy + h / 2 + Math.max(6, h * 0.2) }
    // 左右都有別的標籤 → 上面或下面(標籤底框外);`below` = 左上角定位
    if (row.side === 'below' || row.side === 'above') {
      const top = row.side === 'below' ? (row.y + row.h) * sy + h * 0.6 : row.y * sy - h * 0.6 - fontSize * 1.25
      return { ...base, place: 'below' as const, x: row.x * sx, y: top }
    }
    // 標籤底框比字寬約半個字高,徽章再往外一點才不會蓋到框
    const gap = h * 0.7
    const right = (row.x + row.w) * sx + gap
    // 徽章最寬約 5 個字
    const fits = row.side !== 'left' && right + fontSize * 5 <= viewport.w
    return { ...base, place: fits ? 'right' as const : 'left' as const, x: fits ? right : row.x * sx - gap, y: (row.y + row.h / 2) * sy }
  })
}
