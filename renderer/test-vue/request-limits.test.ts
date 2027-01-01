/** 背景抓價不會一次打太多:失敗要隔一段時間、429 照 Retry-After 暫停、「立即更新」有間隔、重抓時舊的小時走 HTTP 快取 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { AppConfig, initConfig } from '@/web/Config'
import { Host } from '@/web/background/IPC'
import { useLeagues } from '@/web/background/Leagues'
import { useCurrencyExchange } from '@/web/background/currency-exchange'
import { usePriceBook } from '@/web/background/price-book'
import { usePoeninja } from '@/web/background/Prices'

const REC = fs.readFileSync(path.resolve(__dirname, '../../core/test/recordings/currency-exchange/poe2.json'), 'utf8').replaceAll('Conquerors of Wraeclast', 'LEAGUE')
const EMPTY = '{"next_change_id":0,"markets":[]}'
const MIN = 60_000

let cx: Array<{ url: string, fresh: boolean }> = []
let ninja = 0
let cxAnswer: (n: number) => Response
let ninjaAnswer: (n: number) => Response
const traded = () => new Response(REC.replaceAll('LEAGUE', AppConfig().leagueId!))
const limited = (after?: string) => new Response('{}', { status: 429, headers: after ? { 'Retry-After': after } : {} })

/** 走假時鐘,讓請求間隔(250 ms 等)也跑完 */
async function pass (ms: number) { await vi.advanceTimersByTimeAsync(ms); await nextTick() }
const take = () => { const n = { cx: cx.length, ninja }; cx = []; ninja = 0; return n }

describe('背景抓價的請求量', () => {
  beforeEach(async () => {
    await initConfig()
    AppConfig().game = 'poe2'
    AppConfig().realm = 'intl'
    await useLeagues().load()
    vi.useFakeTimers({ now: Date.UTC(2027, 0, 1, 3, 20), toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const proxy = Host.proxy.bind(Host)
    vi.spyOn(Host, 'proxy').mockImplementation(async (url, init) => {
      if (url.includes('/currency-exchange/')) {
        cx.push({ url, fresh: (init?.headers as Record<string, string> | undefined)?.['Cache-Control'] === 'no-cache' })
        return cxAnswer(cx.length)
      }
      if (url.startsWith('https://poe.ninja/')) return ninjaAnswer(++ninja)
      return await proxy(url, init)
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('每日行情與通貨交易所', async () => {
    const book = usePriceBook()

    // 剛開的聯盟:24 小時都沒有成交 → 1 小時內不再自動問
    cxAnswer = () => new Response(EMPTY)
    book.start()
    await pass(MIN)
    expect(book.target.value?.game).toBe('poe2')
    expect(book.failed.value).toBe(true)
    // 2 小時前的走 HTTP 快取
    expect(cx.map(r => r.fresh)).toEqual([true, true, ...Array<boolean>(22).fill(false)])
    take()
    await pass(50 * MIN)
    expect(take().cx).toBe(0)
    await pass(12 * MIN)
    expect(take().cx).toBe(24)

    // 連不上:第一個就停
    cxAnswer = () => new Response('', { status: 500 })
    await pass(2 * MIN)
    await book.refreshNow()
    expect(take().cx).toBe(1)
    // 連按沒有用
    for (let i = 0; i < 5; i++) await book.refreshNow()
    expect(take().cx).toBe(0)
    expect(book.waitUntil.value).toBeGreaterThan(Date.now())
    await pass(MIN)
    expect(book.waitUntil.value).toBe(0)

    // 抓到一半被限流 → 照 Retry-After,期間手動、自動、標價都不再送
    cxAnswer = n => n < 4 ? traded() : limited(String(90 * 60))
    void book.refreshNow()
    await pass(30_000)
    expect(take().cx).toBe(4)
    await book.refreshNow()
    void useCurrencyExchange().request('Exalted Orb')
    await pass(80 * MIN)
    void useCurrencyExchange().request('Exalted Orb')
    await pass(1000)
    expect(take().cx).toBe(0)

    // 時間到了自動補上,之後同一天不再抓
    cxAnswer = traded
    await pass(25 * MIN)
    expect(book.book.value?.hours).toBe(24)
    expect(book.failed.value).toBe(false)
    expect(take().cx).toBe(24)
    await pass(60 * MIN)
    expect(take().cx).toBe(0)
  })

  it('poe.ninja:整批失敗後標價一直觸發也不重抓;429 之後整批停下', async () => {
    const p = usePoeninja()
    const labels = async (ms: number) => { for (let t = 0; t < ms; t += 2000) { p.queuePricesFetch(); await pass(2000) } }
    await pass(MIN)
    ninjaAnswer = () => new Response('', { status: 500 })
    take()
    p.queuePricesFetch()
    await pass(MIN)
    const batch = take().ninja
    expect(batch).toBeGreaterThan(5)
    await labels(MIN)
    expect(take().ninja).toBe(0)
    await labels(3 * MIN)
    expect(take().ninja).toBe(batch)
    // 第二次失敗:隔得更久
    await labels(4 * MIN)
    expect(take().ninja).toBe(0)

    ninjaAnswer = () => limited('1200')
    await labels(3 * MIN)
    expect(take().ninja).toBe(1)
    await labels(15 * MIN)
    await p.load(true)
    expect(take().ninja).toBe(0)
  })
})
