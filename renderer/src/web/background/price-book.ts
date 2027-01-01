/**
 * PoE2 每日行情:每天自動抓一次通貨交易所過去 24 個整點小時的成交,涵蓋交易所全部物品(冷門物品單一小時常沒有成交)。
 * - 啟動時先讀快取(`userData/cache/ninja/poe2_cx-day_*.json`,沿用 poe.ninja 快取的讀寫與 30 天清理);
 *   當天還沒更新過才上網。程式一直開著時每 10 分鐘看一次日期。
 * - 官方 API 沒有「全部物品一次查完」以外的查詢:一小時一份檔案就含所有物品,所以只有 24 個請求,依序送、間隔 250 ms。
 *   2 小時前的檔案內容不會再變 → 走 HTTP 快取,重抓時只有最新兩個小時真的連線。
 * - 失敗後越隔越久才自動再試(`bookRetryMs`);按「立即更新」至少隔 1 分鐘;伺服器要求暫停就等到它說的時間。
 * - 只在 PoE2;瀏覽器預覽分頁只讀快取(手動「立即更新」仍可用),不和主視窗重複抓。
 */
import { computed, readonly, shallowRef, watch } from 'vue'
import { createGlobalState } from '@vueuse/core'
import { CX_HOUR_MS, cxUrl, lastClosedHour, mergeCxHours, type CxHour } from '@exile-appraiser/core/exchange'
import { Host } from './IPC'
import { useCurrencyExchange } from './currency-exchange'
import { BOOK_CHECK_MS, BOOK_HOURS, BOOK_MIN_GAP_MS, BOOK_MIN_HOURS, BOOK_SCHEMA, bookFileKey, bookRetryMs, bookStale, parseBook, type PriceBook } from './price-book-core'
import { pauseOf } from './request-gate'

const GAP_MS = 250

export const usePriceBook = createGlobalState(() => {
  const cx = useCurrencyExchange()
  const target = computed(() => cx.target.value?.game === 'poe2' ? cx.target.value : null)
  const loaded = shallowRef<PriceBook | null>(null)
  const book = computed(() => loaded.value && loaded.value.key === target.value?.key ? loaded.value : null)
  const progress = shallowRef<{ done: number, total: number } | null>(null)
  const failed = shallowRef(false)
  /** 在這之前按「立即更新」沒有作用(0 = 可以按) */
  const waitUntil = shallowRef(0)
  /** 失敗過的聯盟:連續幾次、什麼時候可以自動再試(換走再換回來也算數) */
  const retries = shallowRef<ReadonlyMap<string, { failures: number, at: number }>>(new Map())
  const retryAt = computed(() => retries.value.get(target.value?.key ?? '')?.at ?? 0)
  let waitTimer: ReturnType<typeof setTimeout> | undefined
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

  function waitFor (until: number): void {
    if (until <= waitUntil.value) return
    waitUntil.value = until
    clearTimeout(waitTimer)
    waitTimer = setTimeout(() => { waitUntil.value = 0 }, until - Date.now())
  }

  function setRetry (key: string, r: { failures: number, at: number } | null): void {
    const next = new Map(retries.value)
    if (r) next.set(key, r)
    else next.delete(key)
    retries.value = next
  }

  /** 抓過去 24 小時;不拋錯,結果看 `book` / `failed` */
  async function refresh (): Promise<void> {
    const t = target.value
    if (!t || running === t.key) return
    running = t.key
    const startedAt = Date.now()
    waitFor(startedAt + BOOK_MIN_GAP_MS)
    const mine = () => target.value?.key === t.key
    failed.value = false
    progress.value = { done: 0, total: BOOK_HOURS }
    const hours: CxHour[] = []
    let error: unknown = null
    try {
      const newest = lastClosedHour(Date.now())
      for (let i = 0; i < BOOK_HOURS; i++) {
        const h = await cx.fetchHour(t.realm, t.game, t.league, newest - i * CX_HOUR_MS, i >= 2)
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
    // 抓到一半被要求暫停:就算已經夠用,「立即更新」也要等
    const paused = pauseOf(cxUrl(t.realm, t.game, startedAt))
    waitFor(paused)
    if (!mine()) return
    const data = hours.length >= BOOK_MIN_HOURS ? mergeCxHours(hours) : null
    if (!data?.markets.length) {
      failed.value = true
      const failures = (retries.value.get(t.key)?.failures ?? 0) + 1
      setRetry(t.key, { failures, at: Math.max(startedAt + bookRetryMs(failures, !error), paused) })
      console.warn(`[cx-day] 更新失敗:只抓到 ${hours.length} 小時${error ? `,${(error as Error).message}` : ''}`)
      return
    }
    const next: PriceBook = { schema: BOOK_SCHEMA, key: t.key, fetchedAt: Date.now(), hours: hours.length, data }
    loaded.value = next
    setRetry(t.key, null)
    console.log(`[cx-day] ${t.realm} ${t.league}:${hours.length} 小時、${data.markets.length} 個有成交的市場`)
    try { await Host.ninjaCacheSave('poe2', bookFileKey(t.realm, t.league), JSON.stringify(next)) } catch (e) { console.warn('[cx-day] 寫快取失敗', e) }
  }

  /** 「立即更新」:太密就不理 */
  async function refreshNow (): Promise<void> {
    if (Date.now() >= waitUntil.value) await refresh()
  }

  async function check (): Promise<void> {
    const key = target.value?.key
    if (!key) return
    await readCache()
    if (target.value?.key === key && !Host.isPreview && bookStale(book.value, Date.now()) && Date.now() >= retryAt.value) await refresh()
  }

  /** App 掛載時呼叫一次 */
  function start (): void {
    if (started) return
    started = true
    watch(() => target.value?.key, () => {
      failed.value = retryAt.value > Date.now()
      progress.value = null
      void check()
    }, { immediate: true })
    setInterval(() => { void check() }, BOOK_CHECK_MS)
  }

  return { book, target, progress: readonly(progress), failed: readonly(failed), waitUntil: readonly(waitUntil), retryAt, refreshNow, start }
})
