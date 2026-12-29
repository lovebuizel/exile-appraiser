/**
 * PoE2 通貨標價(地上掉落物 / 通貨交易所 NPC 面板)的純函式:物品名索引、名稱比對、排版判斷。
 * main(`ocr/label-scan.ts`,決定送哪些列)與 renderer(`overlay/LabelPrices.vue`,決定畫什麼)共用同一份規則。
 * 只認「能在通貨交易所買賣」的物品(`data/poe2/exchange-ids.json`);其他物品名也進索引當**誘餌**:
 * OCR 錯一兩個字時,若更像某件不能買賣的物品就不標價,寧可不標也不標錯。
 */

export type LabelLang = 'zh' | 'en'

export interface LabelLine { text: string, x: number, y: number, w: number, h: number }

/**
 * 全形轉半形、英文轉小寫、只留文字與數字(括號 / 冒號 / 撇號 OCR 常漏讀或讀成別的,名稱不靠它們區分)。
 * 等級數字裡的 I / l / | → 1、O → 0:「等級 I6」不能當成 6 級
 */
export function normLabel (s: string): string {
  return s
    .replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/(等\s*級|level)([\s(]*)([\dIl|丨Oo\s]+)/gi, (_, a: string, b: string, n: string) => a + b + n.replace(/[Il|丨]/g, '1').replace(/[Oo]/g, '0'))
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .toLowerCase()
}

export interface LabelIndex {
  lang: LabelLang
  /** 正規化名稱 → 英文 refName;null = 不能在交易所買賣(誘餌) */
  names: ReadonlyMap<string, string | null>
  /** 依長度分組,模糊比對只看長度相近的 */
  byLength: ReadonlyMap<number, readonly string[]>
  /** 名稱跟另一件只差一個字的物品(第一 / 第二圖印、巧匠石 / 策匠石、不同等級…):外觀很像,不能憑「看起來一樣」沿用 */
  alike: ReadonlySet<string>
}

/** `ndjson` = `data/poe2/<語言>/items.ndjson`;`refs` = 交易所物品的英文名 */
export function buildLabelIndex (ndjson: string, refs: Iterable<string>, lang: LabelLang): LabelIndex {
  const tradable = new Set(refs)
  const names = new Map<string, string | null>()
  for (const row of ndjson.split('\n')) {
    if (!row.trim()) continue
    const o = JSON.parse(row) as { name?: string, refName?: string }
    if (!o.name || !o.refName) continue
    const key = normLabel(o.name)
    if (tradable.has(o.refName)) names.set(key, o.refName)
    else if (!names.has(key)) names.set(key, null)
  }
  const byLength = new Map<number, string[]>()
  for (const n of names.keys()) {
    const l = byLength.get(n.length)
    if (l) l.push(n)
    else byLength.set(n.length, [n])
  }
  const shapes = new Map<string, string[]>()
  for (const n of names.keys()) for (let i = 0; i < n.length; i++) {
    const k = `${n.slice(0, i)}*${n.slice(i + 1)}`
    const l = shapes.get(k)
    if (l) l.push(n)
    else shapes.set(k, [n])
  }
  const alike = new Set<string>()
  for (const l of shapes.values()) if (l.length > 1) for (const n of l) { const r = names.get(n); if (r) alike.add(r) }
  return { lang, names, byLength, alike }
}

/** 編輯距離,超過 `max` 就提早放棄(回 max + 1) */
export function editDistance (a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (cur[j] < best) best = cur[j]
    }
    if (best > max) return max + 1
    prev = cur
  }
  return prev[b.length]
}

const digitsOf = (s: string) => s.replace(/\D/g, '')

/** 這個長度容許錯幾個字:繁中每 4 字一個、英文每 8 字一個,最多 2 */
export function allowedErrors (length: number, lang: LabelLang): number {
  return Math.min(2, Math.floor(length / (lang === 'en' ? 8 : 4)))
}

export interface LabelMatch {
  refName: string
  quantity: number
  approx: boolean
  /** 只讀到名稱的第一行(交易所面板名稱太長會換行):還有幾個字在下一行 */
  rest?: number
}

/** 第一行至少幾個字才拿來猜整個名稱 */
export const WRAP_MIN: Record<LabelLang, number> = { zh: 6, en: 12 }

/**
 * 名稱的第一行 → 整個名稱:只有一件物品這樣開頭才算(不能買賣的也算在內);容許認錯一個字。
 * 帶等級的名稱不猜(等級在後半)
 */
function matchWrapped (s: string, index: LabelIndex): { refName: string, rest: number, approx: boolean } | null {
  if (s.length < WRAP_MIN[index.lang]) return null
  let best = 2
  let found: string[] = []
  for (const n of index.names.keys()) {
    if (n.length <= s.length) continue
    let d = 0
    for (let i = 0; i < s.length && d <= best; i++) if (s[i] !== n[i]) d++
    if (d > 1 || d > best) continue
    if (d < best) { best = d; found = [n] } else found.push(n)
  }
  if (found.length !== 1 || /\d$/.test(found[0])) return null
  const ref = index.names.get(found[0])
  return ref ? { refName: ref, rest: found[0].length - s.length, approx: best > 0 } : null
}

/** OCR 文字 → 交易所物品;對不上、不能買賣、或同樣像兩件物品 → null */
export function matchLabel (text: string, index: LabelIndex): LabelMatch | null {
  let s = normLabel(text)
  let quantity = 1
  const q = /^(\d{1,5})[x×](?=\D)/.exec(s)
  if (q) {
    quantity = Math.max(1, Number(q[1]))
    s = s.slice(q[0].length)
  }
  const exact = index.names.get(s)
  if (exact !== undefined) return exact ? { refName: exact, quantity, approx: false } : null
  // 圖示 / 邊框雜訊:繁中名稱頭尾的非中文字去掉再比(結尾的數字是等級,保留)
  if (index.lang === 'zh') {
    const trimmed = s.replace(/^[^㐀-鿿]+/, '').replace(/(?<=[㐀-鿿\d])[^㐀-鿿\d]+$/, '')
    if (trimmed !== s) {
      const hit = index.names.get(trimmed)
      if (hit !== undefined) return hit ? { refName: hit, quantity, approx: false } : null
      s = trimmed
    }
    // 沒有等級的名稱後面不會有數字 → 結尾多讀到的數字去掉再比
    if (!/等級\d+$/.test(s)) {
      s = s.replace(/\d+$/, '')
      const hit = index.names.get(s)
      if (hit !== undefined) return hit ? { refName: hit, quantity, approx: false } : null
    }
  }
  // 三個字的名稱(富豪石、神聖石…)容許認錯一個字,但不能多字 / 少字:交易所的三字名稱彼此都差兩個字以上
  // (只有巧匠石 / 策匠石差一個,分不出來時照下面「同樣像兩件」不標)
  const short = index.lang === 'zh' && /^[㐀-鿿]{3}$/.test(s)
  // 換行的名稱先看開頭:「吉卡尼的惡語靈魂核」跟整個名稱只差一個字,但要記得還有字在下一行(排版用)
  const wrapped = matchWrapped(s, index)
  if (wrapped && !wrapped.approx) return { ...wrapped, quantity }
  const max = short ? 1 : allowedErrors(s.length, index.lang)
  if (max < 1) return wrapped && { ...wrapped, quantity }
  let best = max + 1
  let found: string[] = []
  const slack = short ? 0 : max
  for (let len = s.length - slack; len <= s.length + slack; len++) {
    for (const n of index.byLength.get(len) ?? []) {
      // 等級 / 階級的數字不能猜(差一級價格差很多)
      if (digitsOf(n) !== digitsOf(s)) continue
      const d = editDistance(s, n, Math.min(best, max))
      if (d > max) continue
      if (d < best) { best = d; found = [n] } else if (d === best) found.push(n)
    }
  }
  if (found.length !== 1) return found.length ? null : wrapped && { ...wrapped, quantity }
  if (wrapped && index.names.get(found[0]) === wrapped.refName) return { ...wrapped, quantity }
  const ref = index.names.get(found[0])
  return ref ? { refName: ref, quantity, approx: true } : null
}

/** 等級由 `readLevel` 自己認出來時,換掉 OCR 讀的那一段(「旧」「1日」…);不是帶等級的未切割寶石 → 原文 */
export function withLevel (text: string, level: number | null | undefined, lang: LabelLang): string {
  if (level == null) return text
  if (lang === 'en') return /uncut/i.test(text) ? `${text.replace(/\s*[([{]?\s*[lI1]eve[lI1]?\b[\s\S]*$/i, '')} (Level ${level})` : text
  const name = /^[\s\S]*?切\s*割[\s\S]*?石/.exec(text)
  return name ? `${name[0]}(等級 ${level})` : text
}

/** `b` 是不是 `a` 的下一行(交易所面板名稱太長換行;行距約 1.36 × 字高,未切割寶石的「（等級 N）」會內縮約半個字) */
export function isNextLine (a: Pick<LabelLine, 'x' | 'y' | 'h'>, b: Pick<LabelLine, 'x' | 'y' | 'h'>): boolean {
  const h = Math.min(a.h, b.h)
  const dy = b.y + b.h / 2 - (a.y + a.h / 2)
  return dy > h * 0.95 && dy < h * 1.75 && Math.abs(b.x - a.x) <= h * 1.6
}

/** 至少這麼多列左緣對齊才算交易所面板 */
export const PANEL_MIN_ROWS = 4

/**
 * 這批列是不是 NPC 面板(名稱靠左排成欄)。地上的標籤各自置中、位置零散,左緣不會剛好對齊。
 * 規則:左緣對齊且字高相近的一欄要有 ≥ 2 列,這些欄合計 ≥ 4 列且佔全部一半以上。
 */
export function isExchangePanel (rows: readonly LabelLine[]): boolean {
  if (rows.length < PANEL_MIN_ROWS) return false
  const sorted = [...rows].sort((a, b) => a.x - b.x)
  let aligned = 0
  let start = 0
  for (let i = 1; i <= sorted.length; i++) {
    const head = sorted[start]
    if (i < sorted.length && sorted[i].x - head.x <= head.h * 0.3 && Math.abs(sorted[i].h - head.h) <= head.h * 0.2) continue
    if (i - start >= 2) aligned += i - start
    start = i
  }
  return aligned >= PANEL_MIN_ROWS && aligned * 2 > rows.length
}
