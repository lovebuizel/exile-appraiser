/**
 * PoE2 通貨標價 / 行情頁用的物品資料:交易所物品的名稱、圖示、分類,與 OCR 比對索引。每種語言只讀一次。
 * 不走 parser 的物品表:辨識語言可能與客戶端語言不同,行情頁也要在 PoE2 資料還沒載好時能開。
 */
import { buildLabelIndex, type LabelIndex, type LabelLang } from '@exile-appraiser/core/exchange'

export interface LabelItem { name: string, icon: string, group: string }
export interface LabelData {
  index: LabelIndex
  /** 英文名 → 名稱 / 圖示 / 分類 id('' = 官方清單沒有分類) */
  items: ReadonlyMap<string, LabelItem>
  /** 分類 id → 顯示名(依官方清單順序) */
  groups: ReadonlyMap<string, string>
}

interface StaticData { result: Array<{ id: string, label: string | null, entries: Array<{ text: string }> }> }

const cache = new Map<LabelLang, Promise<LabelData>>()

async function get (path: string): Promise<Response> {
  const res = await fetch(`./data/poe2/${path}`)
  if (!res.ok) throw new Error(`${path}:HTTP ${res.status}`)
  return res
}

async function read (lang: LabelLang): Promise<LabelData> {
  const [ids, ndjson, intl, tw] = await Promise.all([
    get('exchange-ids.json').then(async r => (await r.json() as { ids: Record<string, string[]> }).ids),
    get(`${lang === 'en' ? 'en' : 'cmn-Hant'}/items.ndjson`).then(async r => await r.text()),
    get('trade/intl/static.json').then(async r => await r.json() as StaticData),
    get('trade/tw/static.json').then(async r => await r.json() as StaticData)
  ])
  const groupOf = new Map<string, string>()
  const groups = new Map<string, string>()
  const twLabel = new Map(tw.result.map(g => [g.id, g.label]))
  for (const g of intl.result) {
    for (const e of g.entries) if (Object.hasOwn(ids, e.text)) groupOf.set(e.text, g.id)
  }
  // 血脈輔助寶石:官方清單有這個分類但沒有列出內容,從交易所 Id 認(Gem/、Gems/)
  for (const [ref, list] of Object.entries(ids)) if (!groupOf.has(ref) && list.some(id => /^Gems?\//.test(id))) groupOf.set(ref, 'LineageSupportGems')
  const used = new Set(groupOf.values())
  for (const g of intl.result) if (used.has(g.id)) groups.set(g.id, (lang === 'zh' ? twLabel.get(g.id) : null) ?? g.label ?? g.id)
  const items = new Map<string, LabelItem>()
  for (const row of ndjson.split('\n')) {
    if (!row.trim()) continue
    const o = JSON.parse(row) as { name?: string, refName?: string, icon?: string }
    if (!o.name || !o.refName || !Object.hasOwn(ids, o.refName) || items.has(o.refName)) continue
    items.set(o.refName, { name: o.name, icon: o.icon ?? '', group: groupOf.get(o.refName) ?? '' })
  }
  return { index: buildLabelIndex(ndjson, Object.keys(ids), lang), items, groups }
}

export function loadLabelData (lang: LabelLang): Promise<LabelData> {
  let p = cache.get(lang)
  if (!p) {
    p = read(lang)
    cache.set(lang, p)
    // 失敗不快取,下次再讀
    p.catch(() => { cache.delete(lang) })
  }
  return p
}
