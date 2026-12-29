<!--
  PoE2 通貨標價徽章層(只在 overlay 掛;與符文 / 褻瀆徽章同級):
  - 收 main `label-scan-result`(`ocr/label-scan.ts`)→ 比對物品名、判斷是地上掉落物還是 NPC 面板(`label-layout.ts`)→ 標 ‹70E› / ‹9.7C› / ‹11D›。
  - 標的是單價(與遊戲畫面上的名稱對應,不乘堆疊數量);地上沒有價格的不畫;NPC 面板裡沒有價格的畫淡淡的 ‹–›(= 認得,但近 24 小時沒有成交)。成交很少的淡一點,名稱是模糊比對的前面加「≈」。
  - 符文塑形徽章顯示中 → 這一層收起來(同一個面板上的通貨名不重複標)。
  - 遮罩 / ack / 重送沿用 `useScanLayer.ts`;整層 `pointer-events: none`,不送任何輸入。
-->
<template>
  <div v-if="badges.length" ref="layer" class="lp-layer pob-dark" data-label-layer :style="styleVars">
    <div v-for="b in badges" :key="b.key" class="lp-badge" :class="[`at-${b.place}`, `unit-${b.unit}`, { few: b.few }]"
      data-label="badge" :data-ref="b.refName" :data-unit="b.unit"
      :style="{ left: `${b.x}px`, top: `${b.y}px`, '--lp-fs': `${b.fontSize}px` }">‹<span v-if="b.approx" class="lp-approx">≈</span>{{ b.value }}{{ b.unit }}›</div>
  </div>
</template>

<script lang="ts">
import { computed, defineComponent, onMounted, onUnmounted, shallowRef, watch } from 'vue'
import type { LabelScanEvent, PanelScanRow } from '@ipc/types'
import { AppConfig } from '../Config'
import { Host } from '../background/IPC'
import { loadLabelData } from '../background/label-data'
import { useLabelPrices } from '../background/label-prices'
import { loadedGame } from '../games/active'
import { effectiveOcrLang, ocrTextLangOf } from '../ocr-lang'
import type { LabelIndex } from '@exile-appraiser/core/exchange'
import { badgeStyleVars } from './badge-style'
import { layoutLabels } from './label-layout'
import { overlayLayers } from './overlay-content'
import { bumpDataGeneration, dataGeneration, scanResultKey } from './scan-dedupe'
import { useScanLayer } from './useScanLayer'

export default defineComponent({
  setup () {
    const config = AppConfig()
    const prices = useLabelPrices()
    const rows = shallowRef<PanelScanRow[]>([])
    const client = shallowRef({ w: 0, h: 0 })
    const viewport = shallowRef({ w: window.innerWidth, h: window.innerHeight })
    const index = shallowRef<LabelIndex | null>(null)

    const lang = computed(() => ocrTextLangOf(effectiveOcrLang(config.ocrLang, config.language)))
    watch(() => [lang.value, config.game, config.labelPricesEnabled] as const, async ([l, game, on]) => {
      if (index.value?.lang !== l) index.value = null
      if (game !== 'poe2' || !on || index.value) return
      try {
        const d = await loadLabelData(l)
        if (lang.value !== l) return
        index.value = d.index
        bumpDataGeneration() // 之前收到卻沒畫出的列 → 請 main 重送
      } catch (e) { console.warn(`[label] 讀物品資料失敗:${(e as Error).message}`) }
    }, { immediate: true })

    function handleEvent (e: LabelScanEvent) {
      if (!e.rows.length) {
        // user-resumed 沒有列也不必清(本來就空)
        gate.reset()
        rows.value = []
        return
      }
      if (loadedGame.value !== 'poe2' || !index.value) { resend.missed(); return }
      prices.request()
      const key = scanResultKey(e.rows, e.client, `${lang.value}|${dataGeneration.value}|${e.rows.map(r => `${r.tight ? 't' : ''}${r.side ?? ''}${r.tail ? Math.round(r.tail.x + r.tail.w) : ''}`).join()}`)
      if (gate.repeat(key, rows.value.length > 0)) return
      gate.remember(key)
      rows.value = e.rows
      client.value = e.client
      viewport.value = { w: window.innerWidth, h: window.innerHeight }
    }

    const spots = computed(() => index.value && rows.value.length ? layoutLabels(rows.value, index.value, client.value, viewport.value) : [])
    const badges = computed(() => {
      if (!config.labelPricesEnabled || overlayLayers.rune) return []
      void prices.snapshot.value
      return spots.value.flatMap(s => {
        const p = prices.priceOf(s.refName)
        if (p) return [{ ...s, value: p.short.value, unit: p.short.unit as string, few: p.few }]
        // 匯率都還沒到 = 行情沒載入,不是沒有成交
        return s.panel && prices.rates.value ? [{ ...s, approx: false, value: '–', unit: '', few: true }] : []
      })
    })
    const styleVars = computed(() => badgeStyleVars(config.ocrBadgeStyle, 'rune'))

    const { layer, gate, resend } = useScanLayer<LabelScanEvent>({
      source: 'label',
      subscribe: cb => Host.onLabelScanResult(cb),
      handleEvent,
      drawn: [badges, styleVars],
      showing: () => rows.value.length > 0
    })

    // 有徽章 = overlay 要顯示(遊戲在前景時沒內容會被藏起來)
    watch(() => badges.value.length > 0, (v) => { overlayLayers.label = v }, { immediate: true })
    const onResize = () => { viewport.value = { w: window.innerWidth, h: window.innerHeight } }
    onMounted(() => { window.addEventListener('resize', onResize) })
    onUnmounted(() => {
      window.removeEventListener('resize', onResize)
      overlayLayers.label = false
    })

    return { layer, badges, styleVars }
  }
})
</script>

<style>
.lp-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 38;
}
.lp-badge {
  position: absolute;
  padding: 0 0.3em;
  background: rgba(0, 0, 0, 0.78);
  color: #d5d5d5;
  font-family: var(--badge-font, var(--font-ui));
  font-size: var(--badge-fs, var(--lp-fs));
  font-weight: var(--badge-weight);
  text-shadow: var(--badge-halo);
  line-height: 1.25;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.lp-badge.at-right { transform: translateY(-50%); }
.lp-badge.at-left { transform: translate(-100%, -50%); }
/* 單位顏色:E 灰、C 黃綠、D 紅 */
.lp-badge.unit-C { color: #d9e58a; }
.lp-badge.unit-D { color: #ff6b6b; }
.lp-badge.few { opacity: 0.7; }
.lp-badge .lp-approx { opacity: 0.8; }
</style>
