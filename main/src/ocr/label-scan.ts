/**
 * PoE2 通貨標價的掃描迴圈:地上掉落物標籤與通貨交易所 NPC 面板上「能在交易所買賣」的物品名(不 import electron)。
 * 與符文 / 褻瀆的 `PanelScan` 分開寫,因為那套「整塊交給 OCR、用 OCR 的座標」在整個畫面上不可靠(core `text-boxes.ts` 檔頭):
 *   擷取 → 自己找字框 → 沒看過的框拼成一張黑底圖才 OCR → 結果依框的樣子(`textSignature`)記住 → 位置一律用框。
 * - 同一個標籤只辨識一次:畫面沒動就不會重讀,徽章不閃、不跳位;鏡頭移動時也不必重讀。讀不出名稱的換倍率再試,最多 `MAX_TRIES` 次。
 * - 地上標籤:讀到之後再擷取一次,還在同一個位置才送(角色 / 鏡頭移動中不顯示,否則一定落後);顯示中每 `GROUND_CHECK_MS` 看一次原位置,
 *   不一樣了就立刻收起。NPC 面板不會動,讀到就送。
 * 價格與畫法在 renderer(`overlay/LabelPrices.vue`)。事件 `label-scan-result`;不送任何鍵盤 / 滑鼠輸入。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { PanelScanEvent, PanelScanRow, RuneshapeUiState } from '@ipc/types'
import {
  buildAtlas, buildLabelIndex, cleanCells, findTextBoxes, isExchangePanel, isNextLine, matchLabel, normLabel, readAtlas, readLevel, sameText, SAME_DIGITS_MAX, SAME_MAX, textSignature, withLevel, WRAP_MIN,
  type Bitmap, type Box, type LabelIndex, type LabelLang, type TextSignature
} from '../../../core/src/exchange'
import { yieldToEvents } from '../hotkey-priority'
import type { PhysRect } from './strategy'
import type { OcrLine, OcrWord } from './WinOcr'
import { CLEARING_BLOCKS, nextTickDelay, scanBlock, type ScanBlock, type ScanCapture, type ScanClock, type ScanConfig, type ScanEnv } from './panel-scan'

export const DEFAULT_LABEL_INTERVAL_MS = 800
/** 地上標籤第一次讀到後隔多久再看一次位置有沒有變(辨識本身已經花了一百多 ms,不必再等很久) */
export const GROUND_CONFIRM_MS = 60
/** 另一個掃描(褻瀆 / 符文)正在用 OCR → 隔多久再問一次。它們一次佔 0.5–0.7 秒,照掃描間隔等常常連續撞到,拖成 3 秒才輪到一次 */
export const BUSY_RETRY_MS = 80
/** 地上標籤顯示中,隔多久確認一次還在原位 */
export const GROUND_CHECK_MS = 250
/** 移動多少像素內算沒動 */
export const STILL_PX = 2
export const MAX_TRIES = 3
/** 看起來是真標籤卻一直讀不出來:之後每隔這麼久再試,總共最多 `MAX_TRIES_CLEAN` 次 */
export const RETRY_MS = 4000
export const MAX_TRIES_CLEAN = 8
/** NPC 面板開著時不放棄:超過上面次數後改成每隔這麼久再試一次 */
export const RETRY_PANEL_MS = 12000
/** 重試時輪流用的倍率:同一張圖同一個倍率再讀一次結果不會變 */
const ZOOMS = [1, 0.75, 1.4, 0.88, 1.2]
/** 可疑的框(多半是地形)一次最多讀幾個 */
const MAX_DOUBTFUL = 12
/** 一次最多辨識幾框;其餘下一輪 */
export const MAX_READ = 60
const CACHE_MAX = 600
/** 沒讀懂的字離開畫面多久內,同一個位置還當成它 */
const PLACE_KEEP_MS = 5000
/** 用幾段沒讀懂的字判斷人有沒有停著 */
const MAX_PROBES = 12
/** 送去 OCR 的字高 */
const TARGET_TEXT_PX = 40
const MAX_OCR_DIM = 8000

/** 資料位置與 `locate-data.ts` 相同:打包後在 app 根目錄,開發時在 repo 根或 renderer/dist */
async function readData (rel: string, baseDir: string): Promise<string> {
  let last: unknown
  for (const file of [path.join(baseDir, rel), path.resolve(baseDir, '../..', rel), path.resolve(baseDir, '../../renderer/dist', rel)]) {
    try { return await fs.readFile(file, 'utf8') } catch (e) { last = e }
  }
  throw last
}

export async function loadLabelIndex (lang: LabelLang, baseDir: string = __dirname): Promise<LabelIndex> {
  const [ids, items] = await Promise.all([
    readData('data/poe2/exchange-ids.json', baseDir),
    readData(`data/poe2/${lang === 'en' ? 'en' : 'cmn-Hant'}/items.ndjson`, baseDir)
  ])
  return buildLabelIndex(items, Object.keys((JSON.parse(ids) as { ids: Record<string, string[]> }).ids), lang)
}

/** 辨識結果 → 每段文字(除以倍率換回拼圖座標)。內建模型只給整行、沒有逐字(`words`)→ 整行當一段;拼圖一列只有一框,不會混到別框 */
export function ocrPieces (lines: readonly OcrLine[], scale: number): Array<Box & { text: string }> {
  return lines.flatMap((l): OcrWord[] => l.words?.length ? l.words : [l]).map(p => ({ text: p.text, x: p.x / scale, y: p.y / scale, w: p.w / scale, h: p.h / scale }))
}

export interface LabelScanDeps {
  clock?: ScanClock
  config: () => ScanConfig
  env: () => ScanEnv
  ocrBusy: () => boolean
  hotkeyHold?: () => boolean
  capture: (bounds: PhysRect) => Promise<ScanCapture>
  recognize: (bmp: Bitmap, scale: number) => Promise<Array<Box & { text: string }>>
  drawPending?: () => boolean
  send: (ev: PanelScanEvent) => void
  textLang: () => LabelLang
  load?: (lang: LabelLang) => Promise<LabelIndex>
  log?: (m: string) => void
}

/** `place` = 最近一次看到的位置(沒讀懂的字靠位置認,背後的動畫會讓樣子一直變) */
interface Known { place: Box, sig: TextSignature, text: string, ref: string | null, from: number, to: number, tries: number, used: number, clean: boolean, at: number }
/** `level` = 框尾「(等級 N)」自己認出來的等級(不靠 OCR、不進快取) */
interface Seen { box: Box, sig: TextSignature, level: number | null, hit?: Known }
/** `below` = 換行名稱的第二行(等級在那一行,也要確認沒變) */
interface Item { row: PanelScanRow, ref: string, box: Box, sig: TextSignature, level: number | null, below?: { box: Box, sig: TextSignature } }

export type LabelTick =
  | { kind: 'blocked', block: ScanBlock }
  | { kind: 'overlap' | 'busy' | 'hotkey-hold' | 'mask-wait' | 'still' }
  | { kind: 'scan', boxes: number, read: number, shown: number, panel: boolean, confirm: boolean }
  | { kind: 'error', message: string }

const REAL_CLOCK: ScanClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => { clearTimeout(h as ReturnType<typeof setTimeout>) }
}

export class LabelScan {
  private readonly clock: ScanClock
  private timer: unknown = null
  private running = false
  private ticking = false
  private inFlight = false
  private idle = false
  private waitingMask = false
  private ui: RuneshapeUiState = { panel: false, settings: false, picker: false }
  private readonly indexes = new Map<LabelLang, LabelIndex>()
  private readonly noData = new Set<LabelLang>()
  private known: Known[] = []
  private seq = 0
  /** 上一次完整掃描看到的(判斷地上標籤有沒有在動;原位置還在就沿用) */
  private last: Item[] = []
  private lastPanel = false
  private shown: { items: Item[], panel: boolean, sig: string } | null = null
  /** 剛讀到、還沒確認有沒有在動的 */
  private pending: Item[] = []
  /** 還沒讀懂的字:原地不動的話馬上換倍率再讀,不等掃描間隔 */
  private probes: Array<{ box: Box, sig: TextSignature }> = []
  /** 想用 OCR 但被別的掃描佔著 → `busy`,讓它們下一輪先禮讓 */
  private wanting = false
  private lastFull = Number.NEGATIVE_INFINITY
  private misses = 0
  private lastBlock: ScanBlock | null = null
  private lastError = ''
  private lastLog = ''

  constructor (private readonly deps: LabelScanDeps) { this.clock = deps.clock ?? REAL_CLOCK }

  get busy (): boolean { return this.inFlight || this.wanting }
  private log (m: string) { (this.deps.log ?? console.log)(`[label] ${m}`) }

  start (firstDelayMs = 0): void {
    if (this.running) return
    this.running = true
    this.schedule(firstDelayMs)
  }

  stop (): void {
    this.running = false
    if (this.timer != null) this.clock.clearTimeout(this.timer)
    this.timer = null
  }

  poke (): void {
    if (!this.running || this.ticking) return
    if (this.timer != null) this.clock.clearTimeout(this.timer)
    this.schedule(0)
  }

  wake (): void { if (this.idle) this.poke() }

  drawSettled (): void {
    if (!this.waitingMask) return
    this.waitingMask = false
    this.poke()
  }

  /** renderer 沒畫出最近那份(資料當時沒載好)→ 下一輪照送 */
  resendRows (): void {
    if (this.shown) this.shown.sig = ''
    this.lastFull = Number.NEGATIVE_INFINITY
    this.poke()
  }

  setUiState (s: RuneshapeUiState): void {
    const next = { panel: Boolean(s?.panel), settings: Boolean(s?.settings), picker: Boolean(s?.picker) }
    if (next.panel === this.ui.panel && next.settings === this.ui.settings && next.picker === this.ui.picker) return
    this.ui = next
    this.poke()
  }

  ocrLangChanged (): void {
    this.known = []
    this.last = []
    this.lastFull = Number.NEGATIVE_INFINITY
    this.poke()
  }

  private schedule (ms: number) {
    this.idle = false
    this.timer = this.clock.setTimeout(() => {
      this.timer = null
      void this.tick().then((r) => {
        if (!this.running || this.timer != null) return
        let next = nextTickDelay(r, this.deps.config().intervalMs)
        this.idle = r.kind === 'blocked'
        if (r.kind === 'busy') next = BUSY_RETRY_MS
        else if (r.kind === 'scan' && r.confirm) next = GROUND_CONFIRM_MS
        // 剛確認過還在動 → 補滿到下一次完整掃描就好,不重新數一整個間隔
        else if (r.kind === 'still' && !this.shown && next != null) next = Math.max(GROUND_CONFIRM_MS, next - (this.clock.now() - this.lastFull))
        else if (this.shown && !this.shown.panel && next != null && r.kind !== 'blocked') next = Math.min(next, GROUND_CHECK_MS)
        if (next == null) return
        const idle = this.idle
        this.schedule(next)
        this.idle = idle
      })
    }, ms)
  }

  private emit (reason: 'rows' | 'empty' | 'inactive', rows: PanelScanRow[], client: { w: number, h: number }) {
    this.deps.send({ seq: ++this.seq, ts: this.clock.now(), reason, rows, client })
  }

  private clear (reason: 'empty' | 'inactive', client = { w: 0, h: 0 }) {
    if (this.shown) this.emit(reason, [], client)
    this.shown = null
  }

  async tick (): Promise<LabelTick> {
    if (this.ticking) return { kind: 'overlap' }
    this.ticking = true
    try {
      return await this.run()
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      if (message !== this.lastError) this.log(`失敗:${message}`)
      this.lastError = message
      return { kind: 'error', message }
    } finally {
      this.ticking = false
      this.inFlight = false
    }
  }

  private async index (): Promise<LabelIndex | null> {
    const lang = this.deps.textLang()
    if (!this.indexes.has(lang) && !this.noData.has(lang)) {
      try {
        this.indexes.set(lang, await (this.deps.load ?? loadLabelIndex)(lang))
      } catch (e) {
        this.noData.add(lang)
        this.log(`讀物品名失敗(${lang}):${e instanceof Error ? e.message : String(e)}`)
      }
    }
    return this.indexes.get(lang) ?? null
  }

  private block (block: ScanBlock): LabelTick {
    if (block !== this.lastBlock) this.log(`不掃描:${block}`)
    this.lastBlock = block
    this.last = []
    this.pending = []
    this.probes = []
    this.wanting = false
    // 失焦 / 開著查價面板:NPC 面板的徽章留著,地上的一定會過時 → 收起
    if (CLEARING_BLOCKS.has(block) || (this.shown && !this.shown.panel)) this.clear('inactive')
    return { kind: 'blocked', block }
  }

  private async run (): Promise<LabelTick> {
    const cfg = this.deps.config()
    const env = this.deps.env()
    const b = scanBlock(cfg, env, this.ui, false)
    if (b) return this.block(b)
    const index = await this.index()
    if (!index) return this.block('no-data')
    this.lastBlock = null
    this.wanting = false
    if (this.deps.hotkeyHold?.()) return { kind: 'hotkey-hold' }
    if (this.deps.drawPending?.()) { this.waitingMask = true; return { kind: 'mask-wait' } }
    this.waitingMask = false

    const cap = await this.deps.capture(env.bounds!)
    const img = cap.pixels?.({ x: 0, y: 0, width: cap.size.w, height: cap.size.h })
    if (!img) return { kind: 'error', message: '擷取不支援原始像素' }
    const now = this.clock.now()

    // 地上標籤顯示中:兩次完整掃描之間只看原位置還是不是同一段字
    if (this.shown && !this.shown.panel) {
      const items = this.shown.items
      const still = items.filter(i => holds(i, img, index, false)).length
      if (still * 2 < items.length) {
        this.clear('empty', cap.client)
        this.last = []
      } else if (!this.pending.length && !this.probes.length && now - this.lastFull < cfg.intervalMs) return { kind: 'still' }
    }
    // 上一輪剛讀到的:還在原位 = 人停著 → 馬上標,不必再辨識一次。沒讀懂的還在原位 → 接著換倍率再讀
    if (this.pending.length || this.probes.length) {
      const here = this.pending.filter(i => holds(i, img, index, false))
      const again = this.probes.filter(p => inside(p.box, img) && sameText(textSignature(img, p.box), p.sig, SAME_MAX)).length * 2 >= Math.max(1, this.probes.length)
      this.pending = []
      this.probes = []
      if (here.length) this.show((this.shown?.items ?? []).filter(i => !here.some(h => overlaps(h.box, i.box))).concat(here), false, cap.client)
      if (!again && now - this.lastFull < cfg.intervalMs) return { kind: 'still' }
    }
    // 面板多半已經讀過,不必等;地上的一定要用 OCR → 先等到輪到自己再擷取,位置才是新的
    if (!this.lastPanel && this.deps.ocrBusy()) { this.wanting = true; return { kind: 'busy' } }
    this.lastFull = now

    // 上次認得、原位置還在的 → 直接沿用:背後特效閃動時字框常常這次抓得到、下次抓不到,不能因此少標一個
    const kept = this.last.filter(i => holds(i, img, index, this.lastPanel))
    const blocked: Box[] = []
    // 整個畫面的運算要幾十到兩百 ms → 分段,中間讓出 main;查價熱鍵進來就先放掉這一輪
    await yieldToEvents()
    if (this.deps.hotkeyHold?.()) { this.lastFull = Number.NEGATIVE_INFINITY; return { kind: 'hotkey-hold' } }
    const boxes = findTextBoxes(img, cap.client.h, cap.maskRects ?? [], blocked).filter(b => !kept.some(k => overlaps(k.box, b) || (k.below && overlaps(k.below.box, b))))
    await yieldToEvents()
    if (this.deps.hotkeyHold?.()) { this.lastFull = Number.NEGATIVE_INFINITY; return { kind: 'hotkey-hold' } }
    const seen = boxes.map((box): Seen => {
      const sig = textSignature(img, box)
      const hit = this.known.find(k => sameText(k.sig, sig, k.ref && !strict(k.text, k.ref, index) ? SAME_MAX : SAME_DIGITS_MAX)) ??
        // 地上沒讀懂的(裝備名、介面文字、地形):同一個位置就當同一段,不每一輪重讀。面板不行 —— 捲動後同一格是別的物品
        (this.lastPanel ? undefined : this.known.find(k => k.ref == null && now - k.used < PLACE_KEEP_MS && near(k.place, box)))
      return { box, sig, level: readLevel(img, box), hit }
    })
    // 名稱換行:兩行都讀過就先接起來比(未切割寶石的等級在第二行)
    const paired = (): Map<Seen, { next: Seen, ref: string, text: string }> => {
      const out = new Map<Seen, { next: Seen, ref: string, text: string }>()
      for (const a of seen) {
        // 第一行一定不短;只有一兩個字的是上一格的第二行(「心」),不能拿來當下一格的開頭
        if (!a.hit?.text || normLabel(a.hit.text).length < WRAP_MIN[index.lang]) continue
        for (const b of seen) {
          if (b === a || (b.level == null && !b.hit?.text) || !isNextLine(textStart(a), textStart(b))) continue
          const text = b.level != null ? withLevel(a.hit.text, b.level, index.lang) : `${a.hit.text}\n${b.hit!.text}`
          // 只有一位數又沒看到右括號 = 可能是「20」被遮掉一半,寧可不標
          if (b.level == null && /\D\d$/.test(b.hit!.text.replace(/\s/g, '')) && /切割|uncut/i.test(a.hit.text)) continue
          const m = matchLabel(text, index)
          if (m && m.rest == null && !(a.hit.ref && !matchLabel(a.hit.text, index)?.rest)) { out.set(a, { next: b, ref: m.refName, text }); break }
        }
      }
      return out
    }
    const early = paired()
    const done = new Set([...early].flatMap(([a, p]) => [a, p.next]))
    const want = seen.filter(s => !done.has(s)).filter(({ hit }) => !hit || (hit.ref == null &&
      (hit.tries < MAX_TRIES || (hit.clean && (hit.tries < MAX_TRIES_CLEAN ? now - hit.at >= RETRY_MS : this.lastPanel && now - hit.at >= RETRY_PANEL_MS)))))
    // 真標籤和地形雜訊不排在同一張圖上(會互相干擾);先讀真標籤,都讀完了才輪到可疑的
    const clean = want.length ? cleanCells(buildAtlas(img, want.map(t => t.box)), want.map(t => t.box)) : []
    const good = want.filter((_, i) => clean[i])
    const todo = good.length ? good.slice(0, MAX_READ) : want.slice(0, MAX_DOUBTFUL)
    // 第一次讀的用原本的倍率;重讀的才換倍率,分開送 → 新標籤不會被迫用奇怪的倍率
    for (const group of [todo.filter(t => !t.hit), todo.filter(t => t.hit)]) {
      if (!group.length) continue
      if (!this.inFlight && this.deps.ocrBusy()) { this.wanting = true; this.lastFull = Number.NEGATIVE_INFINITY; return { kind: 'busy' } }
      this.inFlight = true
      if (!await this.read(group, img, index, now, good.length > 0)) { this.lastFull = Number.NEGATIVE_INFINITY; return { kind: 'busy' } }
    }
    this.inFlight = false
    this.lastError = ''
    for (const s of seen) if (s.hit) Object.assign(s.hit, { used: now, place: s.box })
    if (this.known.length > CACHE_MAX) this.known = this.known.sort((x, y) => y.used - x.used).slice(0, CACHE_MAX / 2)

    const pairs = paired()
    const second = new Set([...pairs.values()].map(p => p.next))
    const items = kept.concat(seen.flatMap((s): Item[] => {
      const { box, sig, level } = s
      let hit = s.hit
      // 地上單行的未切割寶石:等級以自己認的為準
      if (hit && level != null) {
        const text = withLevel(hit.text, level, index.lang)
        if (text !== hit.text) hit = { ...hit, text, ref: matchLabel(text, index)?.refName ?? null, to: 1 }
      }
      if (!hit || second.has(s)) return []
      const pair = pairs.get(s)
      const row = { x: box.x + box.w * hit.from + cap.offset.x, y: box.y + cap.offset.y, w: box.w * (hit.to - hit.from), h: box.h }
      if (pair) {
        const n = pair.next
        const tail = { x: n.box.x + cap.offset.x, y: n.box.y + cap.offset.y, w: n.box.w, h: n.box.h }
        return [{ box, sig, level: n.level, ref: pair.ref, row: { text: pair.text, ...row, tail }, below: { box: n.box, sig: n.sig } }]
      }
      if (!hit.ref) return []
      // 只讀到第一行(第二行常常只有一個「心」字,找不到框)→ 依剩幾個字估第二行的位置
      const m = matchLabel(hit.text, index)
      const letter = row.h * (index.lang === 'en' ? 0.5 : 0.95)
      const guess = m?.rest ? { x: row.x, y: row.y + row.h * 1.36, w: m.rest * letter, h: row.h } : null
      const tail = guess && hasInk(img, { ...guess, x: guess.x - cap.offset.x, y: guess.y - cap.offset.y }, box) ? guess : null
      return [{ box, sig, level, ref: hit.ref, row: { text: hit.text, ...row, ...(tail && { tail }) } }]
    }))
    const panel = isExchangePanel(items.map(i => i.row))
    // 名稱正下方緊接著別的字(下一列是換行的名稱,第一行很高)→ 告訴 renderer 別把標價放在下面;沒讀懂的字也算,蓋住就永遠讀不到了
    // `blocked`:一列一列捲動時,上一格的標價會剛好停在換行名稱的第一行上 → 那行讀不了,標價得先讓開
    const around = seen.map(s => s.box).concat(blocked, kept.flatMap(k => k.below ? [k.box, k.below.box] : [k.box]))
    if (panel) for (const i of items) {
      const b = i.box
      // 右緣用字框的:OCR 常漏掉尾巴的「)」,照它的範圍放會蓋到字 → 下次讀不到 → 標價一直閃
      i.row.w = Math.max(i.row.w, b.x + b.w + cap.offset.x - i.row.x)
      i.row.tight = i.row.tight || around.some(o => o.x < b.x + b.w && o.x + o.w > b.x && o.y > b.y + b.h * 0.5 && o.y - (b.y + b.h) < b.h * 1.35)
    }
    // 地上:標價依序試 右 → 左 → 下 → 上,挑第一個沒有別的標籤(金幣、裝備、別的掉落物)也沒有別的標價的位置。
    // 只在第一次看到時決定,之後固定:自己的標價畫上去後畫面就變了,每次重算會跳來跳去
    if (!panel) {
      const texts = seen.filter(s => normLabel(s.hit?.text ?? '').length >= 2).map(s => s.box)
      const spots = kept.map(i => badgeSpot(i.box, i.row.side ?? 'right'))
      for (const i of items) if (!kept.includes(i)) {
        const b = i.box
        const others = items.filter(o => o !== i).map(o => o.box).concat(spots)
        const near = texts.filter(t => t !== b && t.h < b.h * 1.5 && t.h > b.h * 0.65)
        const fits = SIDES.filter(d => d === 'right' || inside(badgeSpot(b, d), img))
        const free = fits.filter(d => { const s = badgeSpot(b, d); return inside(s, img) && !others.concat(near).some(o => overlaps(o, s)) && !labelIn(img, b, s, cap.maskRects ?? []) })
        // 四周都有字 → 寧可蓋住金幣、裝備,不蓋住另一個有標價的
        const side = free[0] ?? fits.find(d => !others.some(o => overlaps(o, badgeSpot(b, d)))) ?? 'right'
        i.row.side = side
        spots.push(badgeSpot(b, side))
        // 從整個標籤的左緣算,不然會蓋到前面的數量「2x」
        if (side !== 'right') Object.assign(i.row, { x: b.x + cap.offset.x, w: i.row.x + i.row.w - b.x - cap.offset.x })
      }
    }
    const prev = this.last
    this.last = items
    this.lastPanel = panel
    const show = panel ? items : items.filter(i => prev.some(p => p.ref === i.ref && Math.abs(p.box.x - i.box.x) <= STILL_PX && Math.abs(p.box.y - i.box.y) <= STILL_PX))
    if (!panel) {
      this.pending = items.filter(i => !show.includes(i))
      this.probes = seen.filter(s => s.hit && !s.hit.ref && s.hit.clean && s.hit.tries < MAX_TRIES).slice(0, MAX_PROBES).map(({ box, sig }) => ({ box, sig }))
    }
    const confirm = this.pending.length > 0 || this.probes.length > 0
    const res: LabelTick = { kind: 'scan', boxes: boxes.length, read: todo.length, shown: show.length, panel, confirm }

    if (!show.length) {
      // 面板偶爾一次沒讀到(說明框蓋住)不收,連續兩次才收
      if (this.shown?.panel && ++this.misses < 2) return res
      this.misses = 0
      this.clear('empty', cap.client)
      return res
    }
    this.misses = 0
    this.show(show, panel, cap.client)
    return res
  }

  /** 送給 renderer(內容跟目前顯示的一樣就不送) */
  private show (items: Item[], panel: boolean, client: { w: number, h: number }): void {
    items.sort((x, y) => x.box.y - y.box.y || x.box.x - y.box.x)
    const sig = `${client.w}x${client.h}|${items.map(i => `${i.ref}@${Math.round(i.row.x)},${i.row.y}${i.row.tight ? 't' : ''}${i.row.side ?? ''}${i.row.tail ? `+${Math.round(i.row.tail.x + i.row.tail.w)}` : ''}`).join('|')}`
    if (this.shown?.sig !== sig) this.emit('rows', items.map(i => i.row), client)
    this.shown = { items, panel, sig }
  }

  /** 辨識一批字框並記住結果;等 OCR 的時候換了辨識語言(結果作廢)→ false */
  private async read (group: Seen[], img: Bitmap, index: LabelIndex, now: number, clean: boolean): Promise<boolean> {
    const atlas = buildAtlas(img, group.map(t => t.box))
    const heights = group.map(t => t.box.h).sort((x, y) => x - y)
    const tries = Math.max(...group.map(t => t.hit?.tries ?? 0))
    const zoom = TARGET_TEXT_PX / heights[heights.length >> 1] * ZOOMS[tries % ZOOMS.length]
    const scale = Math.max(0.5, Math.min(3, zoom, MAX_OCR_DIM / Math.max(atlas.image.width, atlas.image.height)))
    const t0 = this.clock.now()
    const texts = readAtlas(atlas.cells, group.map(t => t.box), await this.deps.recognize(atlas.image, scale))
    if (this.deps.textLang() !== index.lang) return false
    group.forEach((t, i) => {
      const { text, from, to } = texts[i]
      const ref = matchLabel(text, index)?.refName ?? null
      if (t.hit) Object.assign(t.hit, { tries: t.hit.tries + 1, at: now, text, sig: t.sig, ...(ref ? { ref, from, to } : {}) })
      else this.known.push(t.hit = { place: t.box, sig: t.sig, text, ref, from, to, tries: 1, used: now, clean, at: now })
    })
    const names = group.flatMap(t => t.hit?.ref ? [t.hit.ref] : [])
    // 真標籤讀到什麼卻沒對上(裝備、金幣也會列在這):回報「為什麼沒標」時看這裡
    const odd = clean ? group.flatMap(t => t.hit?.ref ? [] : [t.hit!.text.replace(/\s+/g, '') || '(空)']) : []
    const line = `辨識 ${group.length} 框${clean ? '' : '(可疑)'} ×${scale.toFixed(2)},對上 ${names.length}:${names.join(' | ').slice(0, 300)}${odd.length ? `;沒對上:${odd.join(' | ').slice(0, 200)}` : ''}`
    if (line !== this.lastLog && (clean || names.length)) this.log(`${line}(${this.clock.now() - t0} ms)`)
    this.lastLog = line
    return true
  }
}

/** 帶數字、或有另一件只差一個字的名稱:外觀差很少,要用嚴的比 */
const strict = (text: string, ref: string, index: LabelIndex): boolean => /\d/.test(text) || index.alike.has(ref)

/**
 * 原位置還是不是同一段字。地上的掉落物不會原地換成別的等級 → 用寬的(半透明標籤後面有火光也認得);
 * 面板捲動 / 換頁後同一格常是只差等級的另一件 → 帶數字的用嚴的
 */
const holds = (i: Item, img: Bitmap, index: LabelIndex, panel: boolean): boolean => {
  const max = panel && strict(i.row.text, i.ref, index) ? SAME_DIGITS_MAX : SAME_MAX
  const at = (b: Box, sig: TextSignature) => inside(b, img) && sameText(textSignature(img, b), sig, max)
  if (!at(i.box, i.sig) || (i.below && !at(i.below.box, i.below.sig))) return false
  const level = i.level == null ? null : readLevel(img, i.below?.box ?? i.box)
  return level == null || level === i.level
}
/** 名稱真正開始的地方(框的左邊有時多帶到一點圖示) */
const textStart = (s: Seen): Box => ({ ...s.box, x: s.box.x + s.box.w * (s.hit?.from ?? 0) })
const inside = (b: Box, img: { width: number, height: number }) => b.x >= 0 && b.y >= 0 && b.x + b.w <= img.width && b.y + b.h <= img.height
/** 第二行的位置真的有字(夠亮的像素;亮度跟第一行比)—— 只是第一行尾巴少讀一個字的不算換行 */
function hasInk (img: Bitmap, tail: Box, first: Box): boolean {
  const at = (x: number, y: number) => { const o = (y * img.width + x) * img.channels; return Math.max(img.data[o], img.data[o + 1], img.data[o + 2]) }
  const share = (b: Box, min: number) => {
    let n = 0
    let hit = 0
    for (let y = Math.max(0, Math.round(b.y)); y < Math.min(img.height, b.y + b.h); y++) for (let x = Math.max(0, Math.round(b.x)); x < Math.min(img.width, b.x + b.w); x++) { n++; if (at(x, y) >= min) hit++ }
    return n ? hit / n : 0
  }
  let top = 255
  while (top > 60 && share(first, top) < 0.05) top -= 5
  return share(tail, top * 0.85) >= 0.05
}

type Side = NonNullable<PanelScanRow['side']>
const SIDES: readonly Side[] = ['right', 'left', 'below', 'above']
/** 地上標價大約會佔的範圍(位置規則在 renderer `label-layout.ts`,這裡抓寬一點) */
const badgeSpot = (b: Box, side: Side): Box => {
  const w = b.h * 3.2
  const h = b.h * 1.2
  if (side === 'right') return { x: b.x + b.w + b.h * 0.45, y: b.y - b.h * 0.1, w, h }
  if (side === 'left') return { x: b.x - b.h * 0.45 - w, y: b.y - b.h * 0.1, w, h }
  return { x: b.x, y: side === 'below' ? b.y + b.h * 1.5 : b.y - b.h * 0.5 - h, w, h }
}
/** 這個範圍裡有另一個標籤的字:底跟 `own` 一樣暗,上面又有差不多亮的字(地形很少兩樣都有)。分段看,只壓到一角也算 */
function labelIn (img: Bitmap, own: Box, spot: Box, masks: readonly Box[]): boolean {
  const at = (x: number, y: number) => { const o = (y * img.width + x) * img.channels; return Math.max(img.data[o], img.data[o + 1], img.data[o + 2]) }
  const vals: number[] = []
  for (let y = own.y; y < own.y + own.h; y++) for (let x = own.x; x < own.x + own.w; x++) vals.push(at(x, y))
  vals.sort((x, y) => x - y)
  const base = vals[Math.floor(vals.length * 0.3)]
  const ink = vals[Math.floor(vals.length * 0.93)]
  if (ink - base < 50) return false
  const step = own.h * 0.8
  for (let s = spot.x; s < spot.x + spot.w - step / 2; s += step) {
    let n = 0
    let dark = 0
    let lit = 0
    for (let y = Math.max(0, Math.round(spot.y)); y < Math.min(img.height, spot.y + spot.h); y++) for (let x = Math.max(0, Math.round(s)); x < Math.min(img.width, s + step * 1.5); x++) {
      if (masks.some(m => x >= m.x && x < m.x + m.w && y >= m.y && y < m.y + m.h)) continue
      n++
      const v = at(x, y)
      if (v <= base + (ink - base) * 0.3) dark++
      else if (v >= base + (ink - base) * 0.75) lit++
    }
    if (n >= own.h * own.h * 0.5 && dark >= n * 0.45 && lit >= n * 0.06) return true
  }
  return false
}

const near = (a: Box, b: Box) => Math.abs(a.x - b.x) <= STILL_PX && Math.abs(a.y - b.y) <= STILL_PX && Math.abs(a.w - b.w) <= STILL_PX * 2 && Math.abs(a.h - b.h) <= STILL_PX * 2
const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
