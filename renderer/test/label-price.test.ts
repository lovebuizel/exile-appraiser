import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildLabelIndex, CX_UNIT_ID, type CxHour } from '@exile-appraiser/core/exchange'
import { labelPriceOf, selfUnit, shortNumber, shortPrice } from '../src/web/overlay/label-price'
import { layoutLabels } from '../src/web/overlay/label-layout'

/** 使用者截圖的匯率:1 混沌 = 70 崇高、1 神聖 = 9.7 混沌 */
const rates = { exalted: 1 / 70, divine: 9.7 }
const text = (chaos: number, self: 'D' | 'C' | 'E' | null = null) => { const p = shortPrice(chaos, rates, self); return p && p.value + p.unit }

describe('shortPrice(照使用者截圖)', () => {
  it('三種通貨自己不用自己計價', () => {
    expect(text(1, 'C')).toBe('70E')
    expect(text(9.7, 'D')).toBe('9.7C')
    expect(text(1 / 70, 'E')).toBe('0.014C')
  })
  it('到一半就換大單位', () => {
    expect(text(11 * 9.7)).toBe('11D')
    expect(text(0.8 * 9.7)).toBe('0.8D')
    expect(text(4)).toBe('4C')
    expect(text(0.5)).toBe('0.5C')
    expect(text(4.7 / 70)).toBe('4.7E')
    expect(text(11 / 70)).toBe('11E')
  })
  it('沒有價值 → 不寫', () => { expect(text(0)).toBeNull() })
  it('數字', () => { expect([9.96, 9.94, 1, 0.123, 0.0567].map(shortNumber)).toEqual(['10', '9.9', '1', '0.1', '0.057']) })
  it('selfUnit', () => { expect(selfUnit([CX_UNIT_ID.chaos])).toBe('C'); expect(selfUnit(['x'])).toBeNull() })
})

describe('labelPriceOf 的來源順序', () => {
  const hour = (items: number, price: number): CxHour => ({ start: 0, league: 'L', markets: [{ pair: ['A', CX_UNIT_ID.chaos], volume: [items, items * price], lowest: [1, price], highest: [1, price] }] })
  const get = (h: CxHour | null, d: CxHour | null, ninja?: { status: 'ok', key: string, chaos: number, exalted: number, lowConfidence: boolean }) =>
    labelPriceOf('X', ['A'], { hour: h, day: d, rates, ninja })
  it('最近一小時成交夠多 → 用它', () => { expect(get(hour(50, 3), hour(900, 2))).toEqual({ chaos: 3, source: 'hour', few: false }) })
  it('最近一小時成交太少 → 每日行情', () => { expect(get(hour(1, 99), hour(900, 2))).toEqual({ chaos: 2, source: 'day', few: false }) })
  it('只有少量成交 → 標成參考', () => { expect(get(hour(1, 3), null)).toEqual({ chaos: 3, source: 'hour', few: true }) })
  it('交易所沒有 → poe.ninja,照崇高石價換算', () => {
    const p = get(null, null, { status: 'ok', key: 'k', chaos: 5, exalted: 140, lowConfidence: false })!
    expect(p.source).toBe('ninja')
    expect(p.chaos).toBeCloseTo(2)
  })
  it('使用者回報:4 崇高的精髓,有人用神聖石亂成交幾顆 → 仍標 4E,不是 187D', () => {
    const r = { exalted: 0.056, divine: 19 }
    const E = CX_UNIT_ID.exalted
    const D = CX_UNIT_ID.div
    const h = (div: number): CxHour => ({ start: 0, league: 'L', markets: [
      { pair: ['A', E], volume: [5000, 20000], lowest: [1, 4], highest: [1, 4] },
      { pair: ['A', D], volume: [div, div * 187], lowest: [1, 187], highest: [1, 187] }
    ] })
    for (const [hr, day] of [[h(1), h(30)], [null, h(8)], [h(8), null]] as const) {
      const p = labelPriceOf('X', ['A'], { hour: hr, day, rates: r })!
      expect(shortPrice(p.chaos, r)).toEqual({ value: '4', unit: 'E' })
    }
  })
  it('最近一小時整個離譜(只有亂成交)→ 用 24 小時行情;正常漲跌照用最近一小時', () => {
    expect(get(hour(9, 500), hour(900, 2))).toEqual({ chaos: 2, source: 'day', few: false })
    expect(get(hour(9, 4), hour(900, 2))).toEqual({ chaos: 4, source: 'hour', few: false })
  })
  it('只有零星成交、poe.ninja 有價 → 用 poe.ninja', () => {
    expect(get(hour(1, 999), hour(2, 999), { status: 'ok', key: 'k', chaos: 5, exalted: 140, lowConfidence: false })!.source).toBe('ninja')
  })
  it('都沒有 → null', () => { expect(get(null, null)).toBeNull() })
})

describe('layoutLabels', () => {
  const root = path.resolve(import.meta.dirname, '../..')
  const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8')
  const index = buildLabelIndex(read('data/poe2/cmn-Hant/items.ndjson'), Object.keys(JSON.parse(read('data/poe2/exchange-ids.json')).ids), 'zh')
  const row = (t: string, x: number, y: number) => ({ text: t, x, y, w: 100, h: 20 })
  const client = { w: 2000, h: 1000 }
  it('地上:名稱右側;螢幕縮放 2 倍 → 座標減半', () => {
    const [a] = layoutLabels([row('混沌石', 200, 100), row('神聖石', 500, 300)], index, client, { w: 1000, h: 500 })
    expect(a).toMatchObject({ refName: 'Chaos Orb', place: 'right', y: 55 })
    expect(a.x).toBeCloseTo(157)
  })
  it('地上:右邊放不下 → 左側', () => {
    expect(layoutLabels([row('混沌石', 1890, 100)], index, client, client)[0]).toMatchObject({ place: 'left', x: 1876 })
  })
  it('地上:旁邊有別的標籤 → 左側 / 下面 / 上面', () => {
    expect(layoutLabels([{ ...row('混沌石', 400, 100), side: 'left' }], index, client, client)[0]).toMatchObject({ place: 'left', x: 386, panel: false })
    expect(layoutLabels([{ ...row('混沌石', 400, 100), side: 'below' }], index, client, client)[0]).toMatchObject({ place: 'below', x: 400, y: 132 })
    expect(layoutLabels([{ ...row('混沌石', 400, 100), side: 'above' }], index, client, client)[0].y).toBeLessThan(75)
  })
  it('NPC 面板:字框高低差一兩個像素,字級仍全部相同、同欄左緣對齊', () => {
    const rows = [{ ...row('血肉催化劑', 63, 120), h: 22 }, { ...row('適性催化劑', 65, 175), h: 25 }, { ...row('神經催化劑', 306, 120), h: 20 }, { ...row('索伏的催化劑', 306, 175), h: 23 }, { ...row('艾許的催化劑', 63, 230), h: 22 }]
    const out = layoutLabels(rows, index, client, client)
    expect(new Set(out.map(o => o.fontSize)).size).toBe(1)
    expect(new Set(out.map(o => o.x)).size).toBe(2)
  })
  it('NPC 面板:換行的名稱 → 第二行後面;正下方緊接別的字 → 名稱右側', () => {
    const rows = [
      { ...row('吉卡尼的惡語靈魂核', 63, 120), tail: { x: 63, y: 147, w: 20, h: 20 } }, { ...row('神經催化劑', 306, 120), tight: true },
      row('適性催化劑', 63, 175), row('索伏的催化劑', 306, 175)
    ]
    const out = layoutLabels(rows, index, client, client)
    expect(out.map(o => o.place)).toEqual(['right', 'right', 'below', 'below'])
    expect(out[0].x).toBe(91)
    expect(out[0].y).toBeCloseTo(157.2)
    expect(out[1]).toMatchObject({ x: 414, y: 130 })
  })
  it('NPC 面板:名稱下方靠左', () => {
    const rows = [row('血肉催化劑', 63, 120), row('神經催化劑', 306, 120), row('適性催化劑', 63, 175), row('索伏的催化劑', 306, 175)]
    const out = layoutLabels(rows, index, client, client)
    expect(out.every(o => o.place === 'below')).toBe(true)
    expect(out[0]).toMatchObject({ x: 63, y: 146 })
  })
})
