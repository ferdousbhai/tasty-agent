import { describe, expect, it } from 'vitest'

import { accountHistory, accountOverview, compactOrder, compactPosition, HistoryInput } from '../src/account.js'
import { toTable, toolXml } from '../src/compact.js'
import {
  compactGreeks,
  compactMarketMetric,
  compactQuote,
  exchangesForSymbols,
  GreeksInput,
  legQuote,
  MarketMetricsInput,
  marketStatus,
  nextOpenTime,
  SearchInput,
  searchSymbols,
} from '../src/market.js'
import { OrderIdInput } from '../src/orders.js'
import { signedField } from '../src/tastytrade/json.js'
import { compactWatchlist, manageWatchlist, WatchlistInput } from '../src/watchlists.js'
import { equity, fakeBroker, parseToolXml } from './fake-client.js'

const tsla = equity('TSLA')
const spx = { ...equity('SPX'), kind: 'Index' as const }

describe('compact output', () => {
  it('renders an empty table as No data', () => {
    expect(toTable([])).toBe('No data')
  })

  it('aligns a plain table with numeric columns right-aligned', () => {
    expect(toTable([{ sym: 'A', bid: '1.5' }, { sym: 'BBB', bid: '10' }])).toBe('sym  bid\nA    1.5\nBBB   10')
  })

  it('wraps tool output as escaped compact JSON', () => {
    const xml = toolXml('order', { note: 'a<b & c' })
    expect(xml).toBe('<order>{"note":"a&lt;b &amp; c"}</order>')
    expect(parseToolXml(xml, 'order')).toEqual({ note: 'a<b & c' })
  })

  it('keeps only actionable quote fields', () => {
    const row = { symbol: 'TSLA', bid: '10.10', ask: '10.30', 'bid-size': '12', 'ask-size': 9, last: '10.2', 'updated-at': 'x' }
    expect(compactQuote(tsla, row)).toEqual({ sym: 'TSLA', bid: '10.1', ask: '10.3', mid: '10.2', bid_sz: '12', ask_sz: '9' })
  })

  it('refuses a one-sided quote instead of using the last price', () => {
    expect(() => compactQuote(tsla, { symbol: 'TSLA', bid: '10.10', last: '10.2' })).toThrow('ask price')
  })

  it('refuses a crossed or negative quote', () => {
    expect(() => legQuote({ bid: '1.20', ask: '1.00' }, 'AAPL')).toThrow('Crossed quote')
    expect(() => legQuote({ bid: '-1', ask: '1.00' }, 'AAPL')).toThrow('cannot be negative')
  })

  it('reports an index without a two-sided market by its last price', () => {
    expect(compactQuote(spx, { symbol: 'SPX', last: '6500.25' })).toEqual({ sym: 'SPX', last: '6500.25' })
  })

  it('omits stream metadata from Greeks', () => {
    expect(compactGreeks({ eventSymbol: '.TSLA260116C300', price: 10.2, volatility: 0.54321, delta: 0.45, theta: -0.03 })).toEqual({
      sym: '.TSLA260116C300',
      price: 10.2,
      iv: 0.54321,
      delta: 0.45,
      theta: -0.03,
    })
  })

  it('keeps market metrics flat', () => {
    const row = compactMarketMetric({
      symbol: 'TSLA',
      'implied-volatility-index-rank': '0.21',
      'implied-volatility-30-day': '0.550',
      'option-expiration-implied-volatilities': [{ large: 'surface' }],
      beta: '1.2',
      earnings: { 'expected-report-date': '2026-01-20' },
    })
    expect(row).toEqual({ symbol: 'TSLA', iv_rank: '0.21', iv30: '0.55', beta: '1.2', earnings: '2026-01-20' })
    expect(() => compactMarketMetric({ beta: '1' })).toThrow('missing symbol')
  })

  it('compacts positions with signed realized gains', () => {
    const row = compactPosition({
      symbol: 'TSLA',
      'instrument-type': 'Equity Option',
      'underlying-symbol': 'TSLA',
      quantity: 2,
      'quantity-direction': 'Long',
      'average-open-price': '10.50',
      'mark-price': '11.00',
      'realized-day-gain': '0.0',
      'realized-today': '25.5',
      'realized-today-effect': 'Debit',
      'expires-at': '2026-01-16T21:15:00.000+00:00',
    })
    expect(row).toEqual({
      symbol: 'TSLA',
      type: 'Equity Option',
      underlying: 'TSLA',
      qty: '2',
      dir: 'Long',
      avg_open: '10.5',
      mark: '11',
      today: '-25.5',
      expires: '2026-01-16T21:15:00.000+00:00',
    })
  })

  it('renders epoch-millisecond timestamps as ISO time', () => {
    const order = compactOrder({ id: 1, 'updated-at': 1790775524940, legs: [{ action: 'Buy to Open', quantity: 1, symbol: 'X' }] })
    expect(order.updated_at).toBe('2026-09-30T13:38:44.940Z')
  })

  it('pages history from a New York start date', async () => {
    const { broker, client } = fakeBroker((call) => (call.path.endsWith('/transactions') ? { items: [] } : undefined))
    await accountHistory(broker, { type: 'transactions', page_offset: 0, limit: 25 }, new Date('2026-10-02T02:00:00Z'))
    expect(client.calls.at(-1)?.query).toMatchObject({ 'start-date': '2026-07-03', 'per-page': 25, sort: 'Desc' })
    expect(HistoryInput.safeParse({ type: 'orders', transaction_type: 'Trade' }).error?.issues[0]?.message).toBe(
      'transaction_type is only valid for transaction history',
    )
  })

  it('ignores non-numeric fee fields and normalizes signedField inputs', async () => {
    expect(signedField({ amount: ' +10.50 ', 'amount-effect': 'Debit' }, 'amount')).toBe('-10.50')
    expect(signedField({ amount: '   ', 'amount-effect': 'Debit' }, 'amount')).toBeUndefined()
    expect(HistoryInput.parse({ type: 'orders', underlying_symbol: ' aapl ' }).underlying_symbol).toBe('AAPL')
    expect(HistoryInput.safeParse({ type: 'orders', underlying_symbol: '  ' }).success).toBe(false)
    expect(OrderIdInput.safeParse({ order_id: '   ' }).success).toBe(false)
    expect(MarketMetricsInput.parse({ symbols: [' aapl '] }).symbols).toEqual(['AAPL'])

    const { broker } = fakeBroker((call) =>
      call.path.endsWith('/transactions')
        ? {
            items: [
              {
                'transaction-date': '2026-01-16',
                'transaction-type': 'Trade',
                symbol: 'AAPL',
                commission: '1.25',
                'commission-effect': 'Debit',
                'other-charge': 'N/A',
              },
            ],
          }
        : undefined,
    )
    const table = await accountHistory(broker, { type: 'transactions', page_offset: 0, limit: 25 })
    expect(table).toContain('-1.25')
  })

  it('preserves full transaction descriptions without truncating', async () => {
    const description =
      'Assigned 2 contracts of AAPL 260116C00200000 due to early exercise notice with corporate action adjustment memo'
    expect(description.length).toBeGreaterThan(80)
    const { broker } = fakeBroker((call) =>
      call.path.endsWith('/transactions')
        ? { items: [{ 'transaction-date': '2026-01-16', 'transaction-type': 'Trade', symbol: 'AAPL', description }] }
        : undefined,
    )
    const table = await accountHistory(broker, { type: 'transactions', page_offset: 0, limit: 25 })
    expect(table).toContain(description)
  })

  it('paginates positions across all pages in account_overview', async () => {
    const { broker, client } = fakeBroker((call) => {
      if (call.path === '/accounts/5WT00001/positions') {
        expect(call.raw).toBe(true)
        const page = Number(call.query?.['page-offset'] ?? 0)
        return {
          data: {
            items:
              page === 0
                ? [{ symbol: 'AAPL', 'instrument-type': 'Equity', 'underlying-symbol': 'AAPL', quantity: 10 }]
                : [{ symbol: 'MSFT', 'instrument-type': 'Equity', 'underlying-symbol': 'MSFT', quantity: 5 }],
          },
          pagination: { 'per-page': 200, 'page-offset': page, 'total-pages': 2, 'total-items': 2 },
        }
      }
      return undefined
    })
    const overview = await accountOverview(broker, { include: ['positions'] })
    expect(overview.positions).toEqual([
      { symbol: 'AAPL', type: 'Equity', underlying: 'AAPL', qty: '10' },
      { symbol: 'MSFT', type: 'Equity', underlying: 'MSFT', qty: '5' },
    ])
    expect(
      client.calls.filter((call) => call.path === '/accounts/5WT00001/positions').map((call) => call.query),
    ).toEqual([
      { 'per-page': 200, 'include-marks': true, 'page-offset': 0 },
      { 'per-page': 200, 'include-marks': true, 'page-offset': 1 },
    ])
  })

  it('accepts more than 100 option contracts in get_greeks input', () => {
    const options = Array.from({ length: 125 }, (_, index) => ({
      symbol: 'SPY',
      option_type: 'C' as const,
      strike_price: 400 + index,
      expiration_date: '2026-12-18',
    }))
    expect(GreeksInput.safeParse({ options }).success).toBe(true)
  })

  it('returns all symbol search matches by default and notes truncation when limit caps results', async () => {
    const matches = Array.from({ length: 12 }, (_, index) => ({
      symbol: `SYM${index + 1}`,
      description: `Company ${index + 1}`,
    }))
    const { broker } = fakeBroker((call) => (call.path === '/symbols/search/SYM' ? { items: matches } : undefined))

    const parsedDefault = SearchInput.parse({ symbol: 'SYM' })
    expect(parsedDefault.limit).toBeUndefined()
    const all = await searchSymbols(broker, parsedDefault)
    expect(all).toContain('SYM1')
    expect(all).toContain('SYM12')
    expect(all).not.toContain('showing')

    const capped = await searchSymbols(broker, SearchInput.parse({ symbol: 'SYM', limit: 3 }))
    expect(capped).toContain('SYM3')
    expect(capped).not.toContain('SYM4')
    expect(capped).toContain('(showing 3 of 12 matches)')

    const uncapped = await searchSymbols(broker, SearchInput.parse({ symbol: 'SYM', limit: 12 }))
    expect(uncapped).toContain('SYM12')
    expect(uncapped).not.toContain('showing')
  })
})

describe('watchlists', () => {
  const tech = {
    name: 'tech',
    'group-name': 'main',
    'watchlist-entries': [
      { symbol: 'TSLA', 'instrument-type': 'Equity' },
      { symbol: 'NVDA', 'instrument-type': 'Equity' },
    ],
  }

  it('omits symbols until a named fetch', () => {
    expect(compactWatchlist(tech, false)).toEqual({ name: 'tech', group: 'main', symbol_count: 2 })
    expect(compactWatchlist(tech, true).symbols).toEqual(['TSLA:Equity', 'NVDA:Equity'])
    expect(() => compactWatchlist({ name: 'x', 'watchlist-entries': [{ symbol: 'TSLA' }] }, true)).toThrow('instrument-type')
  })

  it('appends to an existing watchlist and creates a missing one', async () => {
    const { broker, client } = fakeBroker((call) => {
      if (call.path === '/watchlists' && call.method === 'GET') return { items: [tech] }
      if (call.method === 'PUT' || call.method === 'POST') return {}
      return undefined
    })
    const add = { action: 'add' as const, watchlist_type: 'private' as const, symbols: [{ symbol: 'AMD', instrument_type: 'Equity' as const }] }
    expect(await manageWatchlist(broker, { ...add, name: 'tech' })).toEqual({ status: 'added', name: 'tech', symbols_added: 1 })
    const putCall = client.calls.at(-1)
    expect(putCall).toMatchObject({ method: 'PUT', path: '/watchlists/tech' })
    expect((putCall?.body as { 'watchlist-entries': unknown[] } | undefined)?.['watchlist-entries']).toHaveLength(3)
    expect(await manageWatchlist(broker, { ...add, name: 'new' })).toEqual({ status: 'created', name: 'new', symbols_added: 1 })
    expect(client.calls.at(-1)).toMatchObject({ method: 'POST', path: '/watchlists' })
  })

  it('deduplicates watchlist adds and reports actual removals without no-op PUTs', async () => {
    const { broker, client } = fakeBroker((call) => {
      if (call.path === '/watchlists' && call.method === 'GET') return { items: [tech] }
      if (call.path === '/watchlists/tech' && call.method === 'GET') return tech
      if (call.method === 'PUT') return {}
      return undefined
    })
    const duplicate = await manageWatchlist(broker, {
      action: 'add',
      watchlist_type: 'private',
      name: 'tech',
      symbols: [{ symbol: 'TSLA', instrument_type: 'Equity' }],
    })
    expect(duplicate).toEqual({ status: 'added', name: 'tech', symbols_added: 0 })
    expect(client.calls.some((call) => call.method === 'PUT')).toBe(false)

    const missingRemove = await manageWatchlist(broker, {
      action: 'remove',
      watchlist_type: 'private',
      name: 'tech',
      symbols: [{ symbol: 'AMD', instrument_type: 'Equity' }],
    })
    expect(missingRemove).toEqual({ status: 'removed', name: 'tech', symbols_removed: 0 })
    expect(client.calls.some((call) => call.method === 'PUT')).toBe(false)

    const partialRemove = await manageWatchlist(broker, {
      action: 'remove',
      watchlist_type: 'private',
      name: 'tech',
      symbols: [
        { symbol: 'TSLA', instrument_type: 'Equity' },
        { symbol: 'AMD', instrument_type: 'Equity' },
      ],
    })
    expect(partialRemove).toEqual({ status: 'removed', name: 'tech', symbols_removed: 1 })
    expect(client.calls.filter((call) => call.method === 'PUT')).toHaveLength(1)
  })

  it('refuses to change a public watchlist', () => {
    expect(WatchlistInput.safeParse({ action: 'delete', watchlist_type: 'public', name: 'x' }).error?.issues[0]?.message).toBe(
      "action='delete' is supported only for private watchlists",
    )
  })
})

describe('market status', () => {
  it('maps streamer symbols to exchanges', () => {
    expect([...exchangesForSymbols(['AAPL', '/ESZ6', './ESZ26C6000:XCME', '/VXZ6', './VXZ26C20:XCBF'])].sort()).toEqual([
      'CFE',
      'CME',
      'Equity',
    ])
  })

  it('finds the next open across session states', () => {
    const now = new Date('2026-10-02T12:00:00Z')
    const next = '2026-10-05T13:30:00Z'
    expect(nextOpenTime({ exchange: 'Equity', status: 'Pre-market', openAt: '2026-10-02T13:30:00Z' }, now)).toBe('2026-10-02T13:30:00Z')
    expect(nextOpenTime({ exchange: 'Equity', status: 'Extended', nextOpenAt: next }, now)).toBe(next)
    expect(
      nextOpenTime({ exchange: 'Equity', status: 'Closed', openAt: '2026-10-01T13:30:00Z', closeAt: '2026-10-01T20:00:00Z', nextOpenAt: next }, now),
    ).toBe(next)
    expect(nextOpenTime({ exchange: 'Equity', status: 'Open' }, now)).toBeUndefined()
  })

  it('reports holidays by the New York date', async () => {
    const { broker } = fakeBroker((call) => {
      if (call.path === '/market-time/sessions/current') {
        return { items: [{ 'instrument-collection': 'Equity', state: 'Closed', 'next-session': { 'open-at': '2026-12-28T14:30:00Z' } }] }
      }
      if (call.path === '/market-time/equities/holidays') return { 'market-holidays': ['2026-12-25'], 'market-half-days': [] }
      return undefined
    })
    // 02:00 UTC on the 26th is still the 25th in New York.
    const status = await marketStatus(broker, { exchanges: ['Equity'] }, new Date('2026-12-26T02:00:00Z'))
    expect(status.current_time_nyc).toBe('2026-12-25T21:00:00-05:00')
    expect(status.exchanges).toEqual([{ exchange: 'Equity', status: 'Closed', is_holiday: true }])
  })

  it('scopes equity holiday flags to Equity, keeps is_half_day while open, and ignores unparseable next_open', async () => {
    const { broker, client } = fakeBroker((call) => {
      if (call.path === '/market-time/sessions/current') {
        const asked = call.query?.['instrument-collections[]'] as string[]
        if (asked.includes('Equity')) {
          return {
            items: [
              { 'instrument-collection': 'Equity', state: 'Open', 'close-at': '2026-11-27T18:00:00Z' },
              { 'instrument-collection': 'CME', state: 'Extended', 'next-session': { 'open-at': 'not-a-date' } },
            ],
          }
        }
        return { items: [{ 'instrument-collection': 'CME', state: 'Closed' }] }
      }
      if (call.path === '/market-time/equities/holidays') return { 'market-holidays': [], 'market-half-days': ['2026-11-27'] }
      return undefined
    })

    const cmeOnly = await marketStatus(broker, { exchanges: ['CME'] }, new Date('2026-11-27T15:00:00Z'))
    expect(cmeOnly.exchanges).toEqual([{ exchange: 'CME', status: 'Closed' }])
    expect(client.calls.some((call) => call.path === '/market-time/equities/holidays')).toBe(false)

    const mixed = await marketStatus(broker, { exchanges: ['Equity', 'CME'] }, new Date('2026-11-27T15:00:00Z'))
    expect(mixed.exchanges).toEqual([
      { exchange: 'Equity', status: 'Open', close_at: '2026-11-27T18:00:00Z', is_half_day: true },
      { exchange: 'CME', status: 'Extended', next_open: 'not-a-date' },
    ])
  })

  it('invalidates a cached DXLink quote token only when it matches', async () => {
    let minted = 0
    const { broker } = fakeBroker((call) =>
      call.path === '/api-quote-tokens' ? { token: `qt-${++minted}`, 'dxlink-url': 'wss://dxlink.example' } : undefined,
    )
    const first = await broker.quoteToken()
    broker.invalidateQuoteToken('different-token')
    expect((await broker.quoteToken()).token).toBe(first.token)
    broker.invalidateQuoteToken(first.token)
    expect((await broker.quoteToken()).token).toBe('qt-2')
  })
})
