# tasty-agent

MCP server for Tastytrade account data, market data, watchlists, and order workflows. TypeScript, calling the Tastytrade REST API and DXLink directly; runs over stdio (`npx tasty-agent`) and on Cloudflare Workers.

## Code index

- `src/tastytrade/`: standalone Tastytrade client (no MCP imports; exported as `tasty-agent/tastytrade` for reuse, e.g. by spicytrade): OAuth token refresh, request gate, API versions, errors, tick-size schedules, DXLink feed
- `src/server.ts`: MCP tool, prompt, and schema registration
- `src/instruments.ts`: instrument specs, resolution, nested option-chain cache
- `src/pricing.ts`: quote-derived signed mid pricing, tick rounding, budget sizing
- `src/orders.ts`: dry-run-first placement, replacement, cancellation, live orders
- `src/market.ts`: REST quotes, DXLink Greeks, metrics, market status, symbol search
- `src/account.ts`: compact balances, positions, orders, transactions, history
- `src/watchlists.ts`: watchlist operations
- `src/broker.ts`: per-request broker context, account selection, and `createBroker` wiring
- `src/compact.ts`: compact rows, money-row signing, aligned tables, and the XML tool-output wrapper
- `src/time.ts`: New York calendar dates, ISO timestamps, and human durations
- `src/stdio.ts`: stdio entry point (npm bin)
- `src/version.ts`: the server version (keep in step with `package.json`)
- `src/shared-load.ts`: in-flight de-duplication for per-request lookups
- `src/worker/`: Cloudflare Worker entry point (bearer auth, `/mcp`) and the `BrokerGate` Durable Object
- `test/`: vitest unit tests with a fake client; `integration.test.ts` is credential-gated
- `commands/portfolio.md`: Claude Code command surface
- `skills/trading/SKILL.md`: Claude Code trading skill

## Boundaries

- Every broker call goes through `TastytradeClient.request`, which acquires the shared gate (two requests per second) first. Never call `fetch` against Tastytrade elsewhere.
- Shared code under `src/` must use only web-standard APIs so it runs on both Node and Workers; Node-only code lives in `src/stdio.ts`, Workers-only code in `src/worker/`.
- On Workers, module state may hold settled values only (tokens, account number, chains), never a pending promise.
- Option chains use the 24-hour `ChainCache`; tests that depend on chain changes must use a fresh cache.
- Order pricing must use `pricing.ts` with `decimal.js`, never JS floats; preserve signed debit/credit semantics. Every placement and replacement is dry-run first and refused on any dry-run warning; mutations are never retried, and an unanswered one is reported as an unknown outcome.
- Keep MCP output compact and never replace selected projections with full API payloads.

## Audit, UI & Ship Rules

- **Scales & comparisons**: keep units, currencies, and instrument tiers separated across compact tables and pricing; use diverging signed (+/-) values where signed and never floor scales at an arbitrary constant.
- **Subtractive UI & clean copy**: keep MCP descriptions, errors, and README prose concise; cut redundant sections, controls, repeated CTAs/links, restating subtitles, and defensive hedges, and keep `npm run lint:prose` (`slop-detector --max-warnings=0`) clean.
- **Security & headers**: never trust raw `X-Forwarded-Host`/`Proto`; keep constant-time Bearer auth, `Cache-Control: no-store`, and security headers (`X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `CSP frame-ancestors`) on all Worker responses.
- **Verify locally**: run `npm run check`, `npm test`, `npm run build`, `npx cf build && npx cf deploy --prebuilt --dry-run`, and live local Worker checks (`vite dev` with `trap` cleanup; if a web UI is added, also check `1440x900` and `390x844` in an isolated `agent-browser --session tasty-agent`).
- **Ship cleanly**: commit and push straight to `main`; self-hosters deploy with `npm run deploy` (never `pnpm deploy` built-in) and verify their live `/mcp` URL (`200`/`401` + security headers).

## Commands

```sh
npm run check
npm test
npm run build
npx cf build && npx cf deploy --prebuilt --dry-run
```

## Releasing

There is no CI and no hosted deployment. Run `npm run check && npm test` before pushing; `prepublishOnly` runs check, tests, and build before every `npm publish`. The Worker is for self-hosting (README, Remote); forks can redeploy on push with Workers Builds using `npm run workers-builds:build`.

To release the npm package, bump the version in `package.json`, `src/version.ts`, and `.claude-plugin/plugin.json` together, then run `npm publish --access public` locally (`prepublishOnly` checks, tests, and builds first) and push a `v<version>` tag.

Credential-gated tests and live brokerage calls require explicit authorization.

## Cloudflare CLI

Use the `cf` CLI for Cloudflare work in this repository: deploys, builds and their
logs, secrets, D1, R2, Tunnels and network routes. Use Wrangler or the dashboard
only where `cf` has no command for the task. Find commands with
`cf cli search "<what you want to do>"`, then check `<command> --help`.
