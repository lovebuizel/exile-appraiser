<!--
  設定 › 通貨行情(只 PoE2):交易所全部物品的每日行情(`background/price-book.ts`),加上遊戲內標價的開關。
  價格規則與遊戲內徽章同一支(`background/label-prices.ts`),兩邊數字一定相同。
-->
<template>
  <div class="mk-page" data-setting="market">
    <section class="card mk-opts">
      <label class="mk-opt">
        <span>{{ t('ppz.market.overlay') }}</span>
        <span class="scan-switch"><input v-model="config.labelPricesEnabled" type="checkbox" role="switch" :aria-checked="config.labelPricesEnabled"
          data-setting="label-prices-enabled"><span class="scan-switch-track" aria-hidden="true"><span class="scan-switch-knob" /></span></span>
      </label>
      <help-tip id="label-prices" :text="t('ppz.market.overlay_hint')" />
      <label class="mk-opt">
        <span>{{ t('ppz.market.interval') }}</span>
        <input class="input sm mk-num" type="number" :min="SCAN_INTERVAL_MIN_MS" :max="SCAN_INTERVAL_MAX_MS" step="100" :value="config.labelPricesIntervalMs"
          data-setting="label-prices-interval" @change="setInterval_($event.target as HTMLInputElement)">
        <span class="mk-dim">ms</span>
      </label>
      <span v-if="!config.overlayMode" class="mk-warn">{{ t('ppz.market.need_overlay') }}</span>
    </section>

    <div class="mk-bar">
      <input v-model="query" type="search" class="input sm mk-search" :placeholder="t('ppz.market.search')" :aria-label="t('ppz.market.search')" data-setting="market-search">
      <select v-model="group" class="select sm" :aria-label="t('ppz.market.col_group')" data-setting="market-group">
        <option value="all">{{ t('ppz.market.group_all') }}</option>
        <option v-for="[id, label] in groupList" :key="id" :value="id">{{ label }}</option>
      </select>
      <span class="mk-dim">{{ t('ppz.market.priced', { priced: pricedCount, total: rows.length }) }}</span>
      <span class="mk-fill" />
      <span class="mk-dim" :class="{ 'mk-warn': failed && !progress }" data-setting="market-status">{{ statusText }}</span>
      <button type="button" class="btn sm" :disabled="!target || progress != null || waitUntil > 0" :title="waitUntil > 0 && !progress ? t('ppz.market.wait', { time: clock(waitUntil) }) : undefined" data-action="market-refresh" @click="refreshNow">{{ t('ppz.market.refresh') }}</button>
    </div>

    <div class="mk-table">
      <div class="mk-row mk-head" aria-hidden="true">
        <span>{{ t('ppz.market.col_item') }}</span><span>{{ t('ppz.market.col_group') }}</span>
        <span class="r">{{ t('ppz.market.col_price') }}</span><span class="r">{{ t('ppz.market.col_e') }}</span><span class="r">{{ t('ppz.market.col_volume') }}</span>
      </div>
      <div class="mk-rows" data-setting="market-rows" :data-count="shown.length">
        <div v-for="r in shown" :key="r.ref" class="mk-row" :data-ref="r.ref">
          <span class="mk-item"><span class="mk-ic"><img v-if="r.icon" :src="r.icon" alt="" loading="lazy" @error="($event.target as HTMLImageElement).style.visibility = 'hidden'"></span><span class="mk-ell">{{ r.name }}</span></span>
          <span class="mk-dim mk-ell">{{ r.groupLabel }}</span>
          <span v-if="r.price" class="r mk-price" :class="[`unit-${r.price.short.unit}`, { few: r.price.few }]" :title="r.price.few ? t('ppz.market.few') : undefined">{{ r.price.short.value }}{{ r.price.short.unit }}</span>
          <span v-else class="r mk-dim">{{ t('ppz.market.no_trade') }}</span>
          <span class="r mk-dim mk-mono">{{ r.exalted }}</span>
          <span class="r mk-dim mk-mono">{{ r.volume }}</span>
        </div>
        <p v-if="!shown.length" class="mk-empty">{{ t('ppz.market.empty') }}</p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { cxRows } from '@exile-appraiser/core/exchange'
import { AppConfig, SCAN_INTERVAL_MAX_MS, SCAN_INTERVAL_MIN_MS, clampRuneshapeInterval } from '@/web/Config'
import { loadLabelData, type LabelData } from '@/web/background/label-data'
import { useLabelPrices } from '@/web/background/label-prices'
import { usePriceBook } from '@/web/background/price-book'
import { useCurrencyExchange } from '@/web/background/currency-exchange'
import { shortNumber } from '@/web/overlay/label-price'
import HelpTip from '../HelpTip.vue'

const { t } = useI18n()
const config = AppConfig()
const cx = useCurrencyExchange()
const prices = useLabelPrices()
const { book, target, progress, failed, waitUntil, retryAt, refreshNow } = usePriceBook()

const data = shallowRef<LabelData | null>(null)
const query = shallowRef('')
const group = shallowRef('all')

watch(() => config.language, async (language) => {
  try { data.value = await loadLabelData(language === 'en' ? 'en' : 'zh') } catch (e) { console.warn(`[label] 讀物品資料失敗:${(e as Error).message}`) }
}, { immediate: true })
onMounted(() => { prices.request() })

const groupList = computed<Array<[string, string]>>(() => {
  const d = data.value
  if (!d) return []
  const out = [...d.groups]
  if ([...d.items.values()].some(i => !i.group)) out.push(['', t('ppz.market.group_other')])
  return out
})

const rows = computed(() => {
  const d = data.value
  if (!d) return []
  void prices.snapshot.value
  const labels = new Map(groupList.value)
  const day = book.value?.data
  const ex = prices.rates.value?.exalted
  return [...d.items].map(([ref, i]) => {
    const price = prices.priceOf(ref)
    // 各計價通貨的市場都算進成交量
    const traded = day ? cxRows(day, cx.idsOf(ref) ?? []).reduce((s, r) => s + r.items, 0) : 0
    return {
      ref,
      name: i.name,
      icon: i.icon,
      group: i.group,
      groupLabel: labels.get(i.group) ?? '',
      price,
      exalted: price && ex ? shortNumber(price.chaos / ex) : '—',
      volume: traded ? traded.toLocaleString() : '—'
    }
  }).sort((a, b) => (b.price?.chaos ?? -1) - (a.price?.chaos ?? -1))
})
const pricedCount = computed(() => rows.value.filter(r => r.price).length)
const shown = computed(() => {
  const q = query.value.trim().toLowerCase()
  return rows.value.filter(r => (group.value === 'all' || r.group === group.value) &&
    (!q || r.name.toLowerCase().includes(q) || r.ref.toLowerCase().includes(q)))
})

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const statusText = computed(() => {
  if (!target.value) return t('ppz.market.no_league')
  if (progress.value) return t('ppz.market.loading', { ...progress.value })
  if (failed.value) return t('ppz.market.failed', { time: clock(retryAt.value) })
  const b = book.value
  return b ? t('ppz.market.updated', { time: new Date(b.fetchedAt).toLocaleString(), hours: b.hours }) : t('ppz.market.never')
})

function setInterval_ (el: HTMLInputElement) {
  config.labelPricesIntervalMs = clampRuneshapeInterval(el.value.trim() === '' ? NaN : Number(el.value))
  el.value = String(config.labelPricesIntervalMs)
}
</script>

<style>
.settings-panel .mk-page { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 0.75em; }
.settings-panel .mk-opts { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 0.75em 1em; }
.settings-panel .mk-opt { display: flex; align-items: center; gap: 0.6em; }
.settings-panel .mk-num { width: 5.5em; }
.settings-panel .mk-bar { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 0.5em; }
.settings-panel .mk-search { width: 14em; }
.settings-panel .mk-fill { flex: 1; }
.settings-panel .mk-dim { font-size: var(--fs-sm); color: var(--ink-2); }
.settings-panel .mk-warn { font-size: var(--fs-sm); color: var(--warn); }
.settings-panel .mk-table { flex: 1; min-height: 0; display: flex; flex-direction: column; border: 1px solid var(--edge-0); border-radius: var(--radius-m); overflow: hidden; }
.settings-panel .mk-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 8em 5em 6em 7em;
  align-items: center;
  gap: 0.75em;
  height: 2.6em;
  padding: 0 0.75em;
  box-sizing: border-box;
  border-bottom: 1px solid var(--edge-0);
}
.settings-panel .mk-rows > .mk-row { content-visibility: auto; contain-intrinsic-height: 2.6em; }
.settings-panel .mk-head { flex: none; height: 2.2em; font-size: var(--fs-xs); color: var(--ink-3); background: var(--surface-0); }
.settings-panel .mk-row .r { text-align: right; }
.settings-panel .mk-rows { flex: 1; min-height: 0; overflow-y: auto; }
.settings-panel .mk-item { display: flex; align-items: center; gap: 0.7em; min-width: 0; }
.settings-panel .mk-ic { flex: none; width: 1.9em; height: 1.9em; display: flex; align-items: center; justify-content: center; }
.settings-panel .mk-ic img { width: 1.8em; height: 1.8em; object-fit: contain; }
.settings-panel .mk-ell { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.settings-panel .mk-price, .settings-panel .mk-mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
.settings-panel .mk-price.unit-C { color: var(--gold); }
.settings-panel .mk-price.unit-D { color: var(--bad); }
.settings-panel .mk-price.few { opacity: 0.6; }
.settings-panel .mk-empty { margin: 1.5em; text-align: center; color: var(--ink-2); }
</style>
