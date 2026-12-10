---
name: trading
description: "Manage TastyTrade brokerage accounts: monitor portfolios, analyze options with Greeks, place and manage multi-leg orders, and read market data. Use when the user asks about account balances, positions, options chains, IV rank, order placement, watchlists, or market status."
---

# TastyTrade Trading

Use the `tasty-agent` MCP server to read TastyTrade account and market data, manage watchlists, and place or manage orders.

## Workflow

1. Call `market_status` to check whether the relevant exchange is open before placing orders or streaming Greeks.
2. Call `account_overview` (default `include=["balances","positions"]`) for net liquidating value, balances, and open positions.
3. Gather market data with the relevant tool:
   - `get_quotes` for stock, option, futures, and index quotes (REST; works outside market hours)
   - `get_greeks` for IV and delta, gamma, theta, vega, rho on option contracts (up to 100 contracts, streamed via DXLink)
   - `get_market_metrics` for IV rank/percentile, beta, liquidity, valuation, dividends, and earnings
   - `search_symbols` to look up tickers by name
4. Verify open positions with `account_overview`, check Greeks for risk, and confirm the trade details with the user before acting.
5. Execute with `place_order`, `replace_order(order_id)` (reprices a live order at the current mid), or `cancel_order(order_id)`.
6. Track state with `list_orders`, `get_history`, and `watchlist`.

## Key Rules

- Never place, replace, or cancel orders without explicit user confirmation.
- Equity and option legs use `Buy to Open`, `Buy to Close`, `Sell to Open`, or `Sell to Close`; futures use `Buy` or `Sell`.
- `place_order` accepts no manual limit price: it resolves live quotes for each leg, prices at tick-aligned net mid, and fails if tick-size data is unavailable (do not retry unchanged).
- Every placement and replacement runs a broker dry run first and is refused if the dry run returns any warning; report the warning instead of retrying. On `place_order`, `dry_run=true` previews and marks such orders `blocked`.
- An "outcome unknown" error means the broker may have applied the change (an order, replacement, cancel, or watchlist edit) without answering. Check `list_orders` or the watchlist before trying again.
- `quantity` is the actual share/contract count. For dollar-budget orders (equities and equity options only), pass top-level `target_value` and omit `quantity` for single-leg orders; for multi-leg spreads with `target_value`, use `quantity` only for the leg ratio (e.g. 1:1 or 2:1).
- Supported `time_in_force` values: `Day`, `GTC`, `Ext`, `Ext Overnight`, `GTC Ext`, `GTC Ext Overnight`, `IOC`.
- Use `get_history(type="transactions")` for trade/money history (default 90 days) and `type="orders"` for order history (default 7 days), paginated with `page_offset` and `limit`.
- `watchlist(action="list")` without `name` returns metadata only; call it again with `name` to fetch a watchlist's symbols.
- Tool outputs return compact projections (bid/ask/mid, sizing, warnings, order summaries), not raw API payloads.
