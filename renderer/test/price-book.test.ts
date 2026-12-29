import { describe, expect, it } from 'vitest'
import { BOOK_SCHEMA, bookFileKey, bookStale, parseBook } from '../src/web/background/price-book-core'

describe('每日行情', () => {
  const at = (d: number, h: number) => new Date(2026, 11, d, h).getTime()
  it('同一天不重抓,跨日就更新', () => {
    expect(bookStale(null, at(28, 9))).toBe(true)
    expect(bookStale({ fetchedAt: at(28, 0) }, at(28, 23))).toBe(false)
    expect(bookStale({ fetchedAt: at(28, 23) }, at(29, 0))).toBe(true)
    expect(bookStale({ fetchedAt: at(29, 0) }, at(28, 0))).toBe(true)
  })
  it('台服中文聯盟名各自一個檔', () => {
    const safe = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '_')
    expect(safe(bookFileKey('tw', '標準模式'))).not.toBe(safe(bookFileKey('tw', '專家模式')))
  })
  it('別的聯盟 / 壞檔不採用', () => {
    const ok = JSON.stringify({ schema: BOOK_SCHEMA, key: 'k', fetchedAt: 1, hours: 24, data: { start: 0, league: 'L', markets: [] } })
    expect(parseBook(ok, 'k')?.hours).toBe(24)
    expect(parseBook(ok, 'other')).toBeNull()
    expect(parseBook('{', 'k')).toBeNull()
  })
})
