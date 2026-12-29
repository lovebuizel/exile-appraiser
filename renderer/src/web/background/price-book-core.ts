/** PoE2 每日行情的快取格式與「該不該更新」(純函式,`renderer/test/price-book.test.ts` 測;排程與抓取在 `price-book.ts`)。 */
import type { CxHour } from '@exile-appraiser/core/exchange'

/** 2 = 每個市場改存中位數(1 是總平均,會被離譜成交拉走)→ 舊快取丟掉重抓 */
export const BOOK_SCHEMA = 2
/** 一次抓幾個整點小時 */
export const BOOK_HOURS = 24
/** 中途失敗時,至少抓到這麼多小時才採用 */
export const BOOK_MIN_HOURS = 6
export const BOOK_CHECK_MS = 10 * 60 * 1000

export interface PriceBook {
  schema: number
  /** `區服|poe2|聯盟` */
  key: string
  fetchedAt: number
  /** 實際抓到幾個小時 */
  hours: number
  data: CxHour
}

/** 快取檔名用的聯盟代號:main 會把非英數字換成 `_`,台服中文聯盟名要先編碼才不會互相蓋掉 */
export const bookFileKey = (realm: string, league: string) => `cx-day_${realm}_${encodeURIComponent(league).replace(/%/g, '-')}`

const dayOf = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` }

/** 每天一次:本地日期換了、沒有資料、或時鐘往回撥 → 要更新 */
export function bookStale (book: Pick<PriceBook, 'fetchedAt'> | null, now: number): boolean {
  return !book || book.fetchedAt > now || dayOf(book.fetchedAt) !== dayOf(now)
}

export function parseBook (text: string | null, key: string): PriceBook | null {
  if (!text) return null
  try {
    const b = JSON.parse(text) as PriceBook
    if (b?.schema !== BOOK_SCHEMA || b.key !== key || !Number.isFinite(b.fetchedAt) || !Array.isArray(b.data?.markets)) return null
    return b
  } catch { return null }
}
