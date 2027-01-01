import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PanelScanEvent } from '../../ipc/types'
import { buildAtlas, cleanCells, findTextBoxes, readAtlas, sameText, SAME_DIGITS_MAX, textSignature, type Bitmap, type Box } from '../../core/src/exchange'
import { LabelScan, loadLabelIndex, MAX_TRIES, MAX_TRIES_CLEAN, ocrPieces } from '../src/ocr/label-scan'

const base = path.resolve(import.meta.dirname, '../dist')
const W = 1280
const H = 1080
type Label = { name: string, x: number, y: number }

/** 假字:每個字 20×20,樣子由字碼決定(同字同樣子);底是雜訊地形,標籤是深色底框 */
function scene (labels: Label[], glow = 0): Bitmap {
  const data = new Uint8Array(W * H * 4)
  let r = 7
  for (let i = 0; i < W * H; i++) { r = (r * 1103515245 + 12345) & 0x7fffffff; data.fill(60 + (r >> 16) % 25, i * 4, i * 4 + 3) }
  const px = (x: number, y: number, v: number) => { data.fill(v, (y * W + x) * 4, (y * W + x) * 4 + 3) }
  for (const l of labels) {
    for (let y = -8; y < 28; y++) for (let x = -8; x < l.name.length * 22 + 8; x++) px(l.x + x, l.y + y, 10 + ((x * 7 + y * 3 + glow) % 23 < 8 ? glow : 0))
    ;[...l.name].forEach((c, i) => {
      const code = c.codePointAt(0)!
      for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) {
        const edge = x < 2 || y < 2 || y > 17
        const bit = (code >> ((x >> 2) + (y >> 3) * 5)) & 1
        if (edge || bit) px(l.x + i * 22 + x, l.y + y, 230)
      }
    })
  }
  return { data, width: W, height: H, channels: 4 }
}

function setup (over: { enabled?: boolean, game?: 'poe1' | 'poe2' } = {}) {
  const sent: PanelScanEvent[] = []
  const st = { labels: [] as Label[], masks: [] as Box[], busy: false, now: 0, garble: false, glow: 0, reads: [] as number[] }
  const scan = new LabelScan({
    clock: { now: () => st.now, setTimeout: () => 0, clearTimeout: () => {} },
    config: () => ({ enabled: over.enabled ?? true, game: over.game ?? 'poe2', region: null, intervalMs: 800 }),
    env: () => ({ overlay: true, gameActive: true, bounds: { x: 0, y: 0, width: W, height: H } }),
    ocrBusy: () => st.busy,
    textLang: () => 'zh',
    load: lang => loadLabelIndex(lang, base),
    log: () => {},
    send: e => { sent.push(e) },
    // 假 OCR:拼圖第 i 列 = 第 i 個字框;依字框位置找回是哪個標籤
    recognize: async (bmp) => {
      const img = scene(st.labels, st.glow)
      const boxes = findTextBoxes(img, H, st.masks)
      const cells = buildAtlas(img, boxes).cells
      st.reads.push(cells.length)
      expect(bmp.width).toBeGreaterThan(0)
      return cells.flatMap((c, i) => {
        const l = st.labels.find(l => Math.abs(l.y - boxes[i].y) < 6 && Math.abs(l.x - boxes[i].x) < 6)
        return l ? [{ text: st.garble ? '口口口口' : l.name, x: 18, y: c.y + c.h / 2 - 10, w: l.name.length * 22, h: 20 }] : []
      })
    },
    capture: async () => {
      const img = scene(st.labels, st.glow)
      return { size: { w: W, h: H }, offset: { x: 0, y: 0 }, client: { w: W, h: H }, fingerprint: () => ({ w: 1, h: 1, data: new Uint8Array(1) }), recognize: async () => ({ lines: [], ms: 0 }), pixels: () => ({ ...img, x: 0, y: 0 }), maskRects: st.masks }
    }
  })
  const tick = async (ms = 1000) => { st.now += ms; return await scan.tick() }
  return { scan, sent, st, tick }
}
const PANEL: Label[] = ['血肉催化劑', '神經催化劑', '適性催化劑', '掠奪催化劑', '死靈催化劑', '嘶鳴催化劑'].map((name, i) => ({ name, x: 100 + (i % 2) * 400, y: 200 + (i >> 1) * 70 }))

describe('辨識結果 → 每段文字', () => {
  it('內建模型只給整行(沒有 words)也讀得到,座標換回拼圖', () => {
    const img = scene(PANEL)
    const boxes = findTextBoxes(img, H)
    const { cells } = buildAtlas(img, boxes)
    const lines = cells.map((c, i) => ({ text: `第${i}框`, x: 36, y: (c.y + c.h / 2 - 10) * 2, w: boxes[i].w * 2, h: 40 }))
    expect(readAtlas(cells, boxes, ocrPieces(lines, 2)).map(t => t.text)).toEqual(boxes.map((_, i) => `第${i}框`))
  })
  it('有逐字結果(macOS)就用逐字', () => {
    const word = (text: string, x: number) => ({ text, x, y: 4, w: 10, h: 10 })
    expect(ocrPieces([{ ...word('ab', 0), words: [word('a', 0), word('b', 20)] }], 2)).toEqual([{ text: 'a', x: 0, y: 2, w: 5, h: 5 }, { text: 'b', x: 10, y: 2, w: 5, h: 5 }])
  })
})

describe('LabelScan', () => {
  it('NPC 面板:第一次就送,位置 = 字框;之後畫面沒變不再辨識、不再送', async () => {
    const { sent, st, tick } = setup()
    st.labels = PANEL
    expect(await tick()).toMatchObject({ kind: 'scan', panel: true, shown: 6, confirm: false })
    expect(sent).toHaveLength(1)
    const r = sent[0].rows.find(r => r.text === '死靈催化劑')!
    expect(Math.abs(r.x - 100)).toBeLessThan(4)
    expect(Math.abs(r.y - 340)).toBeLessThan(4)
    for (let i = 0; i < 5; i++) await tick()
    expect(sent).toHaveLength(1)
    expect(st.reads).toHaveLength(1)
  })
  it('自己的徽章畫在名稱下方 / 右側(含遮罩外擴)不影響下一次辨識', async () => {
    const { sent, st, tick } = setup()
    st.labels = PANEL
    await tick()
    st.masks = PANEL.map(l => ({ x: l.x - 3, y: l.y + 23, w: 60, h: 22 }))
    await tick()
    st.masks = PANEL.map(l => ({ x: l.x + l.name.length * 22 + 11, y: l.y - 3, w: 60, h: 26 }))
    await tick()
    expect(sent).toHaveLength(1)
  })
  it('地上:停住兩次才顯示;移動就收起,不顯示落後的位置;停下來不必重新辨識', async () => {
    const { sent, st, tick } = setup()
    st.labels = [{ name: '混沌石', x: 300, y: 300 }]
    expect(await tick()).toMatchObject({ kind: 'scan', panel: false, shown: 0, confirm: true })
    expect(sent).toHaveLength(0)
    await tick(150)
    expect(sent.map(e => e.reason)).toEqual(['rows'])
    expect(await tick(250)).toEqual({ kind: 'still' })
    st.labels = [{ name: '混沌石', x: 340, y: 320 }]
    await tick(250)
    expect(sent.map(e => e.reason)).toEqual(['rows', 'empty'])
    st.labels = [{ name: '混沌石', x: 380, y: 340 }]
    await tick(150)
    expect(sent).toHaveLength(2)
    await tick(800)
    await tick(60)
    expect(sent.map(e => e.reason)).toEqual(['rows', 'empty', 'rows'])
    expect(st.reads).toHaveLength(1)
  })
  it('地上:同名兩顆都標;標價畫在右側、背後火光閃動時一個都不會掉', async () => {
    const { sent, st, tick } = setup()
    st.labels = [{ name: '蛻變石', x: 300, y: 300 }, { name: '蛻變石', x: 300, y: 350 }]
    await tick()
    await tick(150)
    expect(sent.at(-1)!.rows).toHaveLength(2)
    st.masks = st.labels.map(l => ({ x: l.x + 66 + 11, y: l.y - 3, w: 60, h: 26 }))
    for (let i = 0; i < 12; i++) {
      // 標籤裡的底色變亮變暗、標籤外一圈換成亮的地形
      st.glow = [0, 50, 20, 70, 35, 60][i % 6]
      await tick(i % 2 ? 250 : 900)
    }
    expect(sent).toHaveLength(1)
    st.labels = [st.labels[1]]
    await tick(900)
    expect(sent.at(-1)!.rows).toHaveLength(1)
  })
  const sideOf = async (labels: Label[], stay?: Box) => {
    const { sent, st, tick } = setup()
    st.labels = labels
    await tick()
    st.garble = true // 假 OCR 重讀時對不回原本的框,之後一律當讀不出來
    await tick(150)
    if (stay) {
      st.masks = [stay]
      for (let i = 0; i < 6; i++) await tick(900)
      expect(sent).toHaveLength(1)
    }
    return Object.fromEntries(sent.at(-1)!.rows.map(r => [r.text, r.side]))
  }
  const X = 500
  const Y = 400
  const me = { name: '富豪石', x: X, y: Y }
  const right = { name: '五百金幣', x: X + 66 + 18, y: Y + 7 }
  const left = { name: '三百金幣', x: X - 88 - 18, y: Y - 6 }
  const below = { name: '詛咒之刃', x: X, y: Y + 37 }
  const above = { name: '撕裂長杖', x: X, y: Y - 37 }
  it('地上:標價放沒有別的標籤的那一側(右 → 左 → 下 → 上),放好之後不跳位', async () => {
    expect(await sideOf([me])).toEqual({ 富豪石: 'right' })
    expect(await sideOf([me, right], { x: X - 90, y: Y - 3, w: 74, h: 26 })).toEqual({ 富豪石: 'left' })
    expect(await sideOf([me, right, left], { x: X - 3, y: Y + 30, w: 74, h: 26 })).toEqual({ 富豪石: 'below' })
    expect(await sideOf([me, right, left, below])).toEqual({ 富豪石: 'above' })
  })
  it('地上:四周都有字 → 還是要標,蓋住金幣而不是另一個有價格的;兩個標價不疊在一起', async () => {
    expect(await sideOf([me, { ...right, name: '混沌石' }, left, below, above])).toMatchObject({ 富豪石: 'left' })
    // 完全一樣高、緊貼的兩個通貨不會被讀成一串:一個往左、一個往右
    expect(await sideOf([me, { name: '混沌石', x: X + 66 + 18, y: Y }])).toEqual({ 富豪石: 'left', 混沌石: 'right' })
  })
  it('讀不出名稱只重試幾次', async () => {
    const { sent, st, tick } = setup()
    st.garble = true
    st.labels = [{ name: '混沌石', x: 300, y: 300 }]
    for (let i = 0; i < 4; i++) await tick()
    expect(st.reads).toHaveLength(MAX_TRIES)
    for (let i = 0; i < 60; i++) await tick()
    expect(st.reads).toHaveLength(MAX_TRIES_CLEAN)
    expect(sent).toHaveLength(0)
  })
  it('不能買賣的物品不送;關閉 / PoE1 / 別的掃描忙碌', async () => {
    const a = setup()
    a.st.labels = [{ name: '瓦爾手套', x: 300, y: 300 }]
    await a.tick(); await a.tick()
    expect(a.sent).toHaveLength(0)
    expect(await setup({ enabled: false }).tick()).toEqual({ kind: 'blocked', block: 'disabled' })
    expect(await setup({ game: 'poe1' }).tick()).toEqual({ kind: 'blocked', block: 'not-poe2' })
    const b = setup()
    b.st.labels = PANEL
    b.st.busy = true
    expect(await b.tick()).toEqual({ kind: 'busy' })
  })
})

/** 交易所面板:格子 288×53、左邊圖示、名稱可換行(第一行頂到上框線) */
function panelScene (cells: Array<{ x: number, y: number, lines: string[] }>): Bitmap {
  const img = scene([])
  const px = (x: number, y: number, v: number) => { img.data.fill(v, (y * W + x) * 4, (y * W + x) * 4 + 3) }
  for (const c of cells) {
    for (let y = 0; y < 53; y++) for (let x = 0; x < 288; x++) {
      const border = x === 0 || x === 287 || y === 0 || y === 52
      const icon = Math.hypot(x - 26, y - 26) < 20
      px(c.x + x, c.y + y, border ? 120 : icon ? 230 - Math.round(Math.hypot(x - 20, y - 18) * 5) : 25)
    }
    c.lines.forEach((t, n) => {
      const y0 = c.lines.length === 1 ? 16 : n === 0 ? 1 : 33
      ;[...t].forEach((ch, i) => {
        const code = ch.codePointAt(0)!
        for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) {
          if (x < 2 || y < 2 || y > 17 || (code >> ((x >> 2) + (y >> 3) * 5)) & 1) px(c.x + 58 + i * 22 + x, c.y + y0 + y, 230)
        }
      })
    })
  }
  return img
}

describe('停下來多久才標', () => {
  /** 照真正的排程跑(假時鐘);耗時取自使用者 2026-12-29 的記錄:擷取 + 找字約 180 ms、一次 OCR 150 ms,另外兩個掃描輪流各佔 OCR 600 ms */
  const wait = async (stopAt: number, misreads = 0) => {
    let now = 0
    let due: Array<{ at: number, fn: () => void }> = []
    let sentAt = -1
    let reads = 0
    const labels = () => {
      const moved = Math.min(now, stopAt)
      return [{ name: '混沌石', x: 200 + Math.round(moved / 4) % 400, y: 300 }, { name: '瓦爾手套', x: 300 + Math.round(moved / 4) % 400, y: 500 }]
    }
    let shot = labels()
    const scan = new LabelScan({
      clock: { now: () => now, setTimeout: (fn, ms) => { const h = { at: now + ms, fn }; due.push(h); return h }, clearTimeout: h => { due = due.filter(d => d !== h) } },
      config: () => ({ enabled: true, game: 'poe2', region: null, intervalMs: 800 }),
      env: () => ({ overlay: true, gameActive: true, bounds: { x: 0, y: 0, width: W, height: H } }),
      ocrBusy: () => now % 1000 < 600,
      textLang: () => 'zh',
      load: lang => loadLabelIndex(lang, base),
      log: () => {},
      send: e => { if (e.reason === 'rows' && sentAt < 0 && now >= stopAt) sentAt = now },
      recognize: async (bmp) => {
        now += 150
        const img = scene(shot)
        const still = shot[0].x === labels()[0].x
        if (still) reads++
        return findTextBoxes(img, H).flatMap(b => {
          const one = buildAtlas(img, [b])
          // 拼圖裡有這一框才回字(分批送時框數不同)
          const l = shot.find(l => Math.abs(l.y - b.y) < 6)!
          const n = findTextBoxes(img, H).length
          const row = bmp.height > one.image.height * 1.5 && n > 1 ? buildAtlas(img, findTextBoxes(img, H)).cells[shot.indexOf(l)] : one.cells[0]
          return bmp.height > one.image.height * 1.5 || bmp.width === one.image.width ? [{ text: still && reads <= misreads ? '口口口口' : l.name, x: 18, y: row.y + row.h / 2 - 10, w: l.name.length * 22, h: 20 }] : []
        })
      },
      capture: async () => {
        shot = labels()
        const img = scene(shot)
        now += 30
        return { size: { w: W, h: H }, offset: { x: 0, y: 0 }, client: { w: W, h: H }, fingerprint: () => ({ w: 1, h: 1, data: new Uint8Array(1) }), recognize: async () => ({ lines: [], ms: 0 }), pixels: () => ({ ...img, x: 0, y: 0 }), maskRects: [] }
      }
    })
    scan.start(0)
    while (sentAt < 0 && now < stopAt + 15000) {
      due.sort((a, b) => a.at - b.at)
      const d = due.shift()
      if (!d) { await new Promise(resolve => { setImmediate(resolve) }); continue }
      now = Math.max(now, d.at)
      d.fn()
      while (!due.length) await new Promise(resolve => { setImmediate(resolve) })
    }
    scan.stop()
    return sentAt < 0 ? Infinity : sentAt - stopAt
  }
  it('別的掃描一直佔著 OCR 時,停下來 2 秒內一定標', async () => {
    const all: number[] = []
    for (let t = 2000; t < 4000; t += 230) all.push(await wait(t))
    expect(Math.max(...all)).toBeLessThan(1500)
    // 第一次讀錯:換倍率馬上再讀,不等下一個掃描間隔
    const wrong = [await wait(2000, 1), await wait(2700, 1), await wait(3300, 1)]
    expect(Math.max(...wrong)).toBeLessThan(2500)
  })
})

describe('面板裡讀不出來的不放棄', () => {
  it('面板開著:試滿次數後仍每隔一陣子再試', async () => {
    const { st, tick } = setup()
    st.labels = PANEL
    await tick()
    st.garble = true
    st.labels = [...PANEL, { name: '混沌石', x: PANEL[0].x, y: 700 }]
    for (let i = 0; i < 16; i++) await tick(13000)
    expect(st.reads.length).toBeGreaterThan(MAX_TRIES_CLEAN + 2)
  })
})

describe('交易所面板的格子', () => {
  const cells = [0, 1, 2].flatMap(r => [0, 1].map(c => ({ x: 100 + c * 298, y: 200 + r * 63, lines: r === 1 ? ['吉卡尼的惡語靈魂核', '心'] : ['血肉催化劑'] })))
  it('單行一框、換行兩框(第二行只有一個字也要);圖示與框線不算', () => {
    const b = findTextBoxes(panelScene(cells), 1440)
    expect(b).toHaveLength(8)
    for (const q of b) expect([158, 456].some(x => Math.abs(q.x - x) <= 3)).toBe(true)
    expect(b.filter(q => q.w < 26)).toHaveLength(2)
  })
  it('框線很淡、標價壓在下框線上、分類之間間隔不同:一格都不能少;分類標題不算', () => {
    const at = [0, 63, 171, 234].flatMap(y => [0, 1, 2].map(c => ({ x: 100 + c * 297, y: 200 + y, lines: ['血肉催化劑'] })))
    const img = panelScene(at)
    for (const c of at) for (let y = 0; y < 53; y++) for (let x = 0; x < 288; x++) {
      if (x === 0 || x === 287 || y === 0 || y === 52) img.data.fill(36, ((c.y + y) * W + c.x + x) * 4, ((c.y + y) * W + c.x + x) * 4 + 3)
    }
    // 兩個分類中間的標題,寫的是真的物品名
    const title = panelScene([{ x: 440 - 58, y: 200 + 119, lines: ['混沌石'] }])
    for (let y = 334; y < 358; y++) for (let x = 500; x < 570; x++) { const v = title.data[(y * W + x - 60) * 4]; img.data.fill(v, (y * W + x) * 4, (y * W + x) * 4 + 3) }
    const masks = at.map(c => ({ x: c.x + 55, y: c.y + 41, w: 70, h: 28 }))
    expect(findTextBoxes(img, 1440)).toHaveLength(12)
    expect(findTextBoxes(img, 1440, masks)).toHaveLength(12)
  })
  it('換行名稱的第一行被上一格的標價蓋住:不讀,但要回報(標價才會讓開)', () => {
    const blocked: Box[] = []
    const b = findTextBoxes(panelScene(cells), 1440, [{ x: 155, y: 244, w: 58, h: 28 }], blocked)
    expect(blocked).toHaveLength(1)
    expect(blocked[0].y).toBeGreaterThan(255)
    expect(b.some(q => Math.abs(q.x - blocked[0].x) < 4 && Math.abs(q.y - blocked[0].y) < 4)).toBe(false)
  })
  it('只差一個字的兩格,外觀不會被當成一樣', () => {
    const b = findTextBoxes(panelScene([...cells, { x: 100, y: 389, lines: ['血肉催化刀'] }]), 1440).filter(q => q.x < 300)
    const img = panelScene([...cells, { x: 100, y: 389, lines: ['血肉催化刀'] }])
    expect(sameText(textSignature(img, b[0]), textSignature(img, b[b.length - 1]), SAME_DIGITS_MAX)).toBe(false)
  })
})

describe('半透明標籤後面很亮', () => {
  it('四周不乾淨也找得到整串字,背後的亮塊不算字;沒有字的長方形不算', () => {
    const img = scene([{ name: '高階混沌石', x: 500, y: 400 }])
    const px = (x: number, y: number, c: number[]) => { for (let i = 0; i < 3; i++) img.data[(y * W + x) * 4 + i] = c[i] }
    const at = (x: number, y: number) => img.data[(y * W + x) * 4]
    // 白水晶:外面全亮,標籤裡透出一半多;字色固定
    let r = 99
    for (let y = 340; y < 480; y++) for (let x = 440; x < 680; x++) {
      if (x % 5 === 0 || y % 4 === 0) r = (r * 1103515245 + 12345) & 0x7fffffff
      const g = 150 + (r >> 16) % 105
      const inside = x >= 492 && x < 618 && y >= 392 && y < 428
      if (inside && at(x, y) === 230) px(x, y, [170, 158, 130])
      else px(x, y, inside ? [g * 0.55, g * 0.57, g * 0.57] : [g, g, g])
    }
    const b = findTextBoxes(img, H).filter(q => q.ink)
    expect(b).toHaveLength(1)
    expect(Math.abs(b[0].x - 499) + Math.abs(b[0].y - 399) + Math.abs(b[0].w - 110) + Math.abs(b[0].h - 22)).toBeLessThan(8)
    const atlas = buildAtlas(img, b)
    expect(cleanCells(atlas, b)).toEqual([true])
    for (let y = 400; y < 420; y++) for (let x = 500; x < 610; x++) if (at(x, y) === 170) px(x, y, [70, 72, 72])
    expect(findTextBoxes(img, H).filter(q => q.ink)).toHaveLength(0)
  })
})

describe('字框', () => {
  it('地形不算;只差一個字的名稱指紋不同;名稱被蓋住一截不認', () => {
    const img = scene([{ name: '高階混沌石', x: 100, y: 100 }, { name: '低階混沌石', x: 100, y: 200 }, { name: '高階混沌石', x: 600, y: 500 }])
    const b = findTextBoxes(img, H)
    expect(b).toHaveLength(3)
    const [x, y, z] = b.map(q => textSignature(img, q))
    expect(sameText(x, z)).toBe(true)
    expect(sameText(x, y)).toBe(false)
    expect(findTextBoxes(img, H, [{ x: 95, y: 95, w: 45, h: 30 }]).some(q => q.y < 150)).toBe(false)
  })
})
