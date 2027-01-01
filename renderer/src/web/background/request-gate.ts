/**
 * 背景抓價(poe.ninja、官方通貨交易所)的禮讓規則:
 * - 伺服器回 429,或 503 帶 `Retry-After` → 照它說的時間,這個網域一律不再送(`politeProxy` 直接丟 `PausedError`,不上網);
 * - 其他失敗由呼叫端用 `backoffMs`(`backoff.ts`)越隔越久再試。
 * 交易站查價不走這裡(有自己的限流器與 `withRetryAfter`)。
 */
import { parseRetryAfter } from '@exile-appraiser/core/http'
import { Host } from './IPC'

/** 429 沒說要等多久 */
const PAUSE_DEFAULT_S = 5 * 60
/** 給的時間離譜時的上下限 */
const PAUSE_MIN_S = 5
const PAUSE_MAX_S = 24 * 60 * 60

const pausedUntil = new Map<string, number>()

export class PausedError extends Error {
  constructor (host: string, readonly until: number) { super(`${host} 要求暫停到 ${new Date(until).toLocaleTimeString()}`) }
}

/** 這個網址的網域暫停到什麼時候(毫秒時間戳;0 = 沒有暫停) */
export function pauseOf (url: string, now = Date.now()): number {
  const until = pausedUntil.get(new URL(url).host) ?? 0
  return until > now ? until : 0
}

export async function politeProxy (...[url, init]: Parameters<typeof Host.proxy>): Promise<Response> {
  const host = new URL(url).host
  const until = pauseOf(url)
  if (until) throw new PausedError(host, until)
  const res = await Host.proxy(url, init)
  if (res.status === 429 || (res.status === 503 && res.headers.has('retry-after'))) {
    const s = Math.min(PAUSE_MAX_S, Math.max(PAUSE_MIN_S, parseRetryAfter(res.headers, PAUSE_DEFAULT_S)))
    pausedUntil.set(host, Date.now() + s * 1000)
    console.warn(`[http] ${host} 回 ${res.status},${Math.ceil(s)} 秒內不再送`)
  }
  return res
}
