/**
 * PoE2 每日行情:每天自動抓一次通貨交易所過去 24 個整點小時的成交,涵蓋交易所全部物品(冷門物品單一小時常沒有成交)。
 * - 啟動時先讀快取(`userData/cache/ninja/poe2_cx-day_*.json`,沿用 poe.ninja 快取的讀寫與 30 天清理);
 *   當天還沒更新過才上網。程式一直開著時每 10 分鐘看一次日期。
 * - 官方 API 沒有「全部物品一次查完」以外的查詢:一小時一份檔案就含所有物品,所以只有 24 個請求,依序送、間隔 250 ms。
 * - 只在 PoE2;瀏覽器預覽分頁只讀快取(手動「立即更新」仍可用),不和主視窗重複抓。
 */
import { computed, readonly, shallowRef, watch } from 'vue'
import { createGlobalState } from '@vueuse/core'
import { CX_HOUR_MS, lastClosedHour, mergeCxHours, type CxHour } from '@exile-appraiser/core/exchange'
import { Host } from './IPC'
import { useCurrencyExchange } from './currency-exchange'
import { BOOK_CHECK_MS, BOOK_HOURS, BOOK_MIN_HOURS, BOOK_SCHEMA, bookFileKey, bookStale, parseBook, type PriceBook } from './price-book-core'

const GAP_MS = 250

export const usePriceBook = createGlobalState(() => {
  const cx = useCurrencyExchange()
  const target = computed(() => cx.target.value?.game === 'poe2' ? cx.target.value : null)
  const loaded = shallowRef<PriceBook | null>(null)
  const book = computed(() => loaded.value && loaded.value.key === target.value?.key ? loaded.value : null)
  const progress = shallowRef<{ done: number, total: number } | null>(null)
  const failed = shallowRef(false)
  let running = ''
  let started = false

  async function readCache (): Promise<void> {
    const t = target.value
    if (!t || book.value) return
    let text: string | null = null
    try { text = await Host.ninjaCacheLoad('poe2', bookFileKey(t.realm, t.league)) } catch (e) { console.warn('[cx-day] 讀快取失敗', e) }
    if (target.value?.key !== t.key || book.value) return
    const b = parseBook(text, t.key)
    if (b) loaded.value = b
  }

  /** 抓過去 24 小時;不拋錯,結果看 `book` / `failed` */
  async function refresh (): Promise<void> {
    const t = target.value
    if (!t || running === t.key) return
    running = t.key
    const mine = () => target.value?.key === t.key
    failed.value = false
    progress.value = { done: 0, total: BOOK_HOURS }
    const hours: CxHour[] = []
    let error: unknown = null
    try {
      const newest = lastClosedHour(Date.now())
      for (let i = 0; i < BOOK_HOURS; i++) {
        const h = await cx.fetchHour(t.realm, t.game, t.league, newest - i * CX_HOUR_MS)
        if (!mine()) return
        if (h) hours.push(h)
        progress.value = { done: i + 1, total: BOOK_HOURS }
        await new Promise(resolve => setTimeout(resolve, GAP_MS))
        if (!mine()) return
      }
    } catch (e) {
      error = e
    } finally {
      if (running === t.key) {
        running = ''
        progress.value = null
      }
    }
    if (!mine()) return
    const data = hours.length >= BOOK_MIN_HOURS ? mergeCxHours(hours) : null
    if (!data?.markets.length) {
      failed.value = true
      console.warn(`[cx-day] 更新失敗:只抓到 ${hours.length} 小時${error ? `,${(error as Error).message}` : ''}`)
      return
    }
    const next: PriceBook = { schema: BOOK_SCHEMA, key: t.key, fetchedAt: Date.now(), hours: hours.length, data }
    loaded.value = next
    console.log(`[cx-day] ${t.realm} ${t.league}:${hours.length} 小時、${data.markets.length} 個有成交的市場`)
    try { await Host.ninjaCacheSave('poe2', bookFileKey(t.realm, t.league), JSON.stringify(next)) } catch (e) { console.warn('[cx-day] 寫快取失敗', e) }
  }

  async function check (): Promise<void> {
    const key = target.value?.key
    if (!key) return
    await readCache()
    if (target.value?.key === key && !Host.isPreview && bookStale(book.value, Date.now())) await refresh()
  }

  /** App 掛載時呼叫一次 */
  function start (): void {
    if (started) return
    started = true
    watch(() => target.value?.key, () => {
      failed.value = false
      progress.value = null
      void check()
    }, { immediate: true })
    setInterval(() => { void check() }, BOOK_CHECK_MS)
  }

  return { book, target, progress: readonly(progress), failed: readonly(failed), refresh, start }
})
