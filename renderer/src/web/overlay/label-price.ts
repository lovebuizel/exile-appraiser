/**
 * PoE2 通貨標價的價格與寫法(純函式,`renderer/test/label-price.test.ts` 測)。
 * 價格順序:交易所最近一小時(成交夠多、而且沒有跟 24 小時行情差太多)→ 每日行情(24 小時中位數)→ poe.ninja(只國際服)→ 成交很少的那些。
 * 同一物品有好幾個計價通貨的市場時取**成交件數**最多的,不用符文徽章的「總值最大」:便宜物品有人用神聖石亂成交一顆,
 * 總值就超過正常市場好幾千顆(2026-12-28 使用者回報:低階探尋精髓 4 崇高標成 187 神聖)。
 * 寫法照使用者給的截圖:`70E` / `9.7C` / `11D`;值到大單位的一半就用大單位(`0.5C`、`0.8D`)。
 */
import { CX_UNIT_ID, cxRows, type CxHour, type CxUnit } from '@exile-appraiser/core/exchange'
import type { PriceOfResult } from '../background/price-of'
import { CX_FEW_ITEMS, type RuneRates } from './rune-price'

export type LabelUnit = 'D' | 'C' | 'E'
export type LabelSource = 'hour' | 'day' | 'ninja'
export interface LabelPrice { chaos: number, source: LabelSource, few: boolean }
export interface ShortPrice { value: string, unit: LabelUnit }

/** 值到大單位的這個比例就用大單位 */
export const UNIT_SWITCH = 0.5

/** 最近一小時的價格超過 24 小時行情這麼多倍(或低於它的倒數)→ 當成亂成交,改用 24 小時行情 */
export const HOUR_MAX_DRIFT = 3

/** 成交件數最多的市場;價格換成混沌石 */
export function mostTraded (hour: CxHour | null, rates: RuneRates, ids: readonly string[]): { chaos: number, items: number } | null {
  if (!hour) return null
  const worth: Record<CxUnit, number> = { div: rates.divine, exalted: rates.exalted, chaos: 1 }
  // 三種計價通貨本身照匯率,1 神聖石才會正好是 1 神聖石
  for (const u of ['div', 'exalted', 'chaos'] as const) if (ids.includes(CX_UNIT_ID[u])) return { chaos: worth[u], items: Infinity }
  const rows = cxRows(hour, ids)
  if (!rows.length) return null
  const best = rows.reduce((a, b) => b.items > a.items ? b : a)
  return { chaos: best.price * worth[best.unit], items: best.items }
}

export function labelPriceOf (
  refName: string,
  ids: readonly string[],
  d: { hour: CxHour | null, day: CxHour | null, rates: RuneRates | null, ninja?: PriceOfResult }
): LabelPrice | null {
  const hour = d.rates ? mostTraded(d.hour, d.rates, ids) : null
  const day = d.rates ? mostTraded(d.day, d.rates, ids) : null
  const solid = (p: { items: number } | null): p is { chaos: number, items: number } => p != null && p.items >= CX_FEW_ITEMS
  if (solid(hour)) {
    const drift = solid(day) ? hour.chaos / day.chaos : 1
    if (drift <= HOUR_MAX_DRIFT && drift >= 1 / HOUR_MAX_DRIFT) return { chaos: hour.chaos, source: 'hour', few: false }
  }
  if (solid(day)) return { chaos: day.chaos, source: 'day', few: false }
  if (d.ninja?.status === 'ok') {
    // 以崇高石價為準換成交易所匯率,同一畫面的數字才能互相比較
    const chaos = d.rates && d.ninja.exalted != null ? d.ninja.exalted * d.rates.exalted : d.ninja.chaos
    return { chaos, source: 'ninja', few: d.ninja.lowConfidence === true }
  }
  const thin = day ?? hour
  return thin ? { chaos: thin.chaos, source: day ? 'day' : 'hour', few: true } : null
}

/** 三種計價通貨本身是哪個單位(自己不能用自己計價) */
export function selfUnit (ids: readonly string[]): LabelUnit | null {
  return ids.includes(CX_UNIT_ID.div) ? 'D' : ids.includes(CX_UNIT_ID.chaos) ? 'C' : ids.includes(CX_UNIT_ID.exalted) ? 'E' : null
}

/** 10 以上取整、以下一位小數(去掉 .0);不到 0.1 留兩位有效數字 */
export function shortNumber (n: number): string {
  if (n >= 9.95) return String(Math.round(n))
  if (n >= 0.095) return String(Math.round(n * 10) / 10)
  return String(Number(n.toPrecision(2)))
}

export function shortPrice (chaos: number, rates: RuneRates, self: LabelUnit | null = null): ShortPrice | null {
  if (!(chaos > 0)) return null
  const units = ([['D', rates.divine], ['C', 1], ['E', rates.exalted]] as Array<[LabelUnit, number]>)
    .filter(([u, v]) => u !== self && v > 0)
    .sort((a, b) => b[1] - a[1])
  if (!units.length) return null
  const [unit, worth] = units.find(([, v]) => chaos / v >= UNIT_SWITCH) ?? units[units.length - 1]
  return { value: shortNumber(chaos / worth), unit }
}
