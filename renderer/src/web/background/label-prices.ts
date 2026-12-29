/** PoE2 通貨標價的查價入口(徽章層與行情頁共用):把最近一小時、每日行情、poe.ninja 接成一個 `priceOf(英文名)`。 */
import { computed } from 'vue'
import { createGlobalState } from '@vueuse/core'
import { useCurrencyExchange } from './currency-exchange'
import { usePriceBook } from './price-book'
import { usePoeninja } from './Prices'
import { cxRates, type RuneRates } from '../overlay/rune-price'
import { labelPriceOf, selfUnit, shortPrice, type LabelPrice, type ShortPrice } from '../overlay/label-price'

export const useLabelPrices = createGlobalState(() => {
  const cx = useCurrencyExchange()
  const { book } = usePriceBook()
  const ninja = usePoeninja()

  const ninjaRates = computed<RuneRates | null>(() => {
    const exalted = ninja.exaltedRate.value
    const divine = ninja.xchgRate.value
    return exalted && divine ? { exalted, divine } : null
  })
  /** 顯示用匯率:最近一小時 → 每日行情 → poe.ninja */
  const cxRate = computed(() => cxRates(cx.hour.value) ?? cxRates(book.value?.data ?? null))
  const rates = computed(() => cxRate.value ?? ninjaRates.value)

  /** 顯示標價時呼叫:最近一小時與 poe.ninja 都是需要才抓,同一小時 / 時效內不重抓 */
  function request (): void {
    void cx.request('Exalted Orb')
    ninja.queuePricesFetch()
  }

  function priceOf (refName: string): (LabelPrice & { short: ShortPrice }) | null {
    const r = rates.value
    if (!r) return null
    const ids = cx.idsOf(refName) ?? []
    const p = labelPriceOf(refName, ids, { hour: cx.hour.value, day: book.value?.data ?? null, rates: cxRate.value, ninja: ninja.priceOf(refName) })
    const short = p && shortPrice(p.chaos, r, selfUnit(ids))
    return p && short ? { ...p, short } : null
  }

  return { rates, priceOf, request, snapshot: ninja.snapshot }
})
