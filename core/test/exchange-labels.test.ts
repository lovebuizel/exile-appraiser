import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildLabelIndex, cxRows, isExchangePanel, matchLabel, mergeCxHours, parseCxHour, readLevel, withLevel, CX_UNIT_ID, type CxHour, type LabelLine } from '../src/exchange'
import { LEVEL_CROPS } from './fixtures-level'

const root = path.resolve(import.meta.dirname, '../..')
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8')
const refs = Object.keys(JSON.parse(read('data/poe2/exchange-ids.json')).ids)
const zh = buildLabelIndex(read('data/poe2/cmn-Hant/items.ndjson'), refs, 'zh')
const en = buildLabelIndex(read('data/poe2/en/items.ndjson'), refs, 'en')
const ref = (s: string, i = zh) => matchLabel(s, i)?.refName ?? null

describe('matchLabel', () => {
  it('使用者截圖上的名稱(OCR 字間有空白)', () => {
    expect(ref('混 沌 石')).toBe('Chaos Orb')
    expect(ref('破 裂 石')).toBe('Fracturing Orb')
    expect(ref('神 聖 石')).toBe('Divine Orb')
    expect(ref('完 美 強 化 精 髓')).toBe('Perfect Essence of Enhancement')
    expect(matchLabel('3 x 玻 璃 彈 珠', zh)).toEqual({ refName: "Glassblower's Bauble", quantity: 3, approx: false })
    for (const s of ['血肉催化劑', '索伏的催化劑', '托沃的催化劑', '艾許的催化劑', '夏烏拉的催化劑', '精製神經催化劑', '裂痕斷片', '裂痕石']) expect(ref(s), s).not.toBeNull()
  })
  it('交易所全部物品,繁中與英文名稱都對回自己', () => {
    for (const i of [zh, en]) {
      const got = new Set([...i.names].filter(([, r]) => r).map(([n]) => ref(n, i)))
      expect(got.size).toBe(refs.length)
    }
  })
  it('不能買賣的物品、一般句子不標', () => {
    expect(ref('瓦爾手套（階級 3）')).toBeNull()
    expect(ref('我要買混沌石嗎')).toBeNull()
    expect(ref('')).toBeNull()
  })
  it('錯一個字救得回來;同樣像兩件物品就不標', () => {
    expect(matchLabel('完美強化精隨', zh)).toEqual({ refName: 'Perfect Essence of Enhancement', quantity: 1, approx: true })
    // 掉了第一個字:「高階」「低階」都差一個字
    expect(ref('階強化精髓')).toBeNull()
    expect(ref('口口的催化劑')).toBeNull()
  })
  it('等級數字自己認:真截圖;右括號被遮住就不認', () => {
    for (const c of LEVEL_CROPS) {
      const g = Buffer.from(c.gray, 'base64')
      const data = new Uint8Array(g.length * 4)
      g.forEach((v, i) => data.fill(v, i * 4, i * 4 + 3))
      const img = { data, width: c.w, height: c.h, channels: 4 }
      let right = c.w - 1
      const lit = (x: number) => { for (let y = 0; y < c.h; y++) if (g[y * c.w + x] > 120) return true; return false }
      while (!lit(right)) right--
      expect(readLevel(img, { x: 0, y: 0, w: right + 2, h: c.h }), String(c.level)).toBe(c.level)
      while (lit(right)) right--
      expect(readLevel(img, { x: 0, y: 0, w: right, h: c.h })).toBeNull()
    }
  })
  it('等級以自己認的為準:OCR 把 18 讀成「旧」也對;別的物品不動', () => {
    expect(ref(withLevel('未切割的技能寶石（等級 旧）', 18, 'zh'))).toBe('Uncut Skill Gem (Level 18)')
    expect(ref(withLevel('未 切 割 的 技 能 寶 石', 19, 'zh'))).toBe('Uncut Skill Gem (Level 19)')
    expect(withLevel('Uncut Skill Gem (Level l8)', 18, 'en')).toBe('Uncut Skill Gem (Level 18)')
    expect(withLevel('保衛之盔（階級 2）', 2, 'zh')).toBe('保衛之盔（階級 2）')
    expect(withLevel('未切割的技能寶石（等級 16）', null, 'zh')).toBe('未切割的技能寶石（等級 16）')
  })
  it('未切割寶石:括號漏讀 / 讀錯都對得上;I6 = 16 級,不會標成 6 級', () => {
    for (const s of ['未 切 割 的 技 能 寶 石 ( 等 級 16 )', '未切割的技能寶石等級16', '末切割的技能寶石(等級16', '未切割的技能寶石〈等級 I6〉', '未切割的技能寶石（等級 l6）', '. 未切割的技能寶石（等級 16） |']) expect(ref(s), s).toBe('Uncut Skill Gem (Level 16)')
    expect(ref('未切割的技能寶石')).toBeNull()
    expect(ref('未切割的技能寶石（等級 1O）')).toBe('Uncut Skill Gem (Level 10)')
  })
  it('三個字的名稱:認錯一個字救得回來;多字少字 / 分不出來的不標', () => {
    for (const s of ['富豪右', '冨豪石', '富毫石', '10x 富豪右']) expect(ref(s), s).toBe('Regal Orb')
    expect(ref('神聖右')).toBe('Divine Orb')
    for (const s of ['豪石', '口匠石', '口口石', '厚背刀', '44 金幣']) expect(ref(s), s).toBeNull()
  })
  it('換行的名稱:只讀到第一行也認得出整個名稱,並記得還剩幾個字;兩行接起來 = 完整名稱', () => {
    expect(matchLabel('吉卡尼的惡語靈魂核', zh)).toEqual({ refName: "Jiquani's Soul Core of Malediction", quantity: 1, approx: false, rest: 1 })
    expect(matchLabel('瓜特利斯的的耐久靈', zh)).toMatchObject({ refName: "Guatelitzi's Soul Core of Endurance", rest: 3 })
    expect(matchLabel('吉卡尼的惡語靈魂核\n心', zh)).toEqual({ refName: "Jiquani's Soul Core of Malediction", quantity: 1, approx: false })
    // 等級在第二行:只看第一行不能猜
    expect(ref('未切割的技能寶石')).toBeNull()
    expect(ref('未切割的技能寶石\n(等級 7)')).toBe('Uncut Skill Gem (Level 7)')
    // 好幾件都這樣開頭
    expect(ref('吉卡尼的')).toBeNull()
  })
  it('只差一個字的名稱要用嚴格外觀比對', () => {
    for (const r of ["Sevira's First Signet", "Sevira's Second Signet", 'Uncut Skill Gem (Level 7)', "Artificer's Orb"]) expect(zh.alike.has(r), r).toBe(true)
    expect(zh.alike.has('Fracturing Orb')).toBe(false)
  })
  it('等級數字不猜', () => {
    expect(ref('Uncut Skill Gem (Level 19)', en)).toBe('Uncut Skill Gem (Level 19)')
    expect(ref('Uncut Skill Gem (Level 99)', en)).toBeNull()
  })
})

describe('isExchangePanel', () => {
  const at = (x: number, y: number, h = 20): LabelLine => ({ text: '', x, y, w: 100, h })
  it('三欄靠左對齊 = 面板;零散或置中的地上標籤不是', () => {
    expect(isExchangePanel([at(63, 45), at(306, 46), at(549, 45), at(64, 98), at(306, 97), at(550, 98)])).toBe(true)
    expect(isExchangePanel([at(170, 105), at(95, 138), at(325, 118), at(236, 182), at(228, 216)])).toBe(false)
    expect(isExchangePanel([at(60, 0), at(60, 50)])).toBe(false)
  })
})

describe('mergeCxHours', () => {
  const D = CX_UNIT_ID.div
  const hour = (start: number, m: CxHour['markets']): CxHour => ({ start, league: 'L', markets: m })
  it('依件數加權的中位數;兩份順序相反也對得上;離譜的一小時拉不動價格', () => {
    const merged = mergeCxHours([
      hour(3, [{ pair: ['A', D], volume: [10, 20], lowest: [1, 1], highest: [1, 3] }]),
      hour(2, [{ pair: [D, 'A'], volume: [30, 10], lowest: [1, 2], highest: [4, 1] }]),
      hour(1, [{ pair: ['A', D], volume: [2, 2000], lowest: [1, 1], highest: [1, 1] }])
    ])!
    expect(merged.start).toBe(1)
    expect(cxRows(merged, ['A'])).toEqual([{ unit: 'div', price: 3, low: 2, high: 1000, items: 22 }])
  })
  it('沒有成交的市場不留;沒有資料 → null', () => {
    expect(mergeCxHours([hour(1, [{ pair: ['A', D], volume: [0, 0], lowest: [0, 0], highest: [0, 0] }])])!.markets).toEqual([])
    expect(mergeCxHours([])).toBeNull()
  })
  it('真實錄製檔:同一小時併兩次,均價不變', () => {
    const raw = JSON.parse(read('core/test/recordings/currency-exchange/poe2.json'))
    const league = raw.markets.find((m: { volume_traded: Record<string, number> }) => Object.values(m.volume_traded).every(v => v > 0)).league
    const h = parseCxHour(raw, 0, league)!
    const twice = mergeCxHours([h, h])!
    const ids = new Set(h.markets.flatMap(m => m.pair))
    let n = 0
    for (const id of ids) for (const r of cxRows(h, [id])) {
      const t = cxRows(twice, [id]).find(x => x.unit === r.unit)!
      expect(Math.abs(t.price / r.price - 1)).toBeLessThan(1e-9)
      expect(t.items).toBe(r.items * 2)
      n++
    }
    expect(n).toBeGreaterThan(0)
  })
})
