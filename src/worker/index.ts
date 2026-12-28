import { createMcpHandler } from '@modelcontextprotocol/server'

import { createBroker, type BrokerMemo } from '../broker.js'
import { ChainCache } from '../instruments.js'
import { createServer } from '../server.js'
import { memoryTokenStore } from '../tastytrade/client.js'
import { SERVER_VERSION } from '../version.js'
import type { BrokerGate } from './broker-gate.js'

export { BrokerGate } from './broker-gate.js'

export interface Env {
  TASTYTRADE_CLIENT_SECRET: string
  TASTYTRADE_REFRESH_TOKEN: string
  TASTYTRADE_ACCOUNT_ID?: string
  TASTYTRADE_API_BASE?: string
  /** Callers must present `Authorization: Bearer <MCP_BEARER_TOKEN>`. */
  MCP_BEARER_TOKEN: string
  BROKER_GATE: DurableObjectNamespace<BrokerGate>
}

const MCP_PATH = '/mcp'

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy':
    'accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
}

// Settled values only: a pending promise is request-scoped I/O and must not cross requests.
const tokenStore = memoryTokenStore()
// A smaller chain cache than Node's: an isolate has 128 MB in all.
const chains = new ChainCache(50_000)
const memo: BrokerMemo = {}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname !== MCP_PATH) {
      return textResponse(`tasty-agent ${SERVER_VERSION}: MCP endpoint is ${MCP_PATH}\n`, 404)
    }
    const bearerToken = env.MCP_BEARER_TOKEN?.trim()
    const clientSecret = env.TASTYTRADE_CLIENT_SECRET?.trim()
    const refreshToken = env.TASTYTRADE_REFRESH_TOKEN?.trim()
    if (!bearerToken || !clientSecret || !refreshToken) {
      return textResponse(
        'Server is not configured: set the MCP_BEARER_TOKEN, TASTYTRADE_CLIENT_SECRET and TASTYTRADE_REFRESH_TOKEN secrets.\n',
        500,
      )
    }
    if (!(await bearerMatches(request.headers.get('Authorization'), bearerToken))) {
      return textResponse('Unauthorized\n', 401, { 'WWW-Authenticate': 'Bearer', Vary: 'Authorization' })
    }

    const gate = env.BROKER_GATE.getByName('tastytrade')
    const broker = createBroker({
      clientSecret,
      refreshToken,
      accountId: env.TASTYTRADE_ACCOUNT_ID,
      apiBase: env.TASTYTRADE_API_BASE,
      gate: { acquire: () => gate.acquire() },
      chains,
      tokenStore,
      memo,
    })
    return withSecurityHeaders(await createMcpHandler(() => createServer(broker)).fetch(request), { varyAuth: true })
  },
} satisfies ExportedHandler<Env>

function withSecurityHeaders(response: Response, options: { varyAuth?: boolean } = {}): Response {
  const headers = new Headers(response.headers)
  const cacheControl = headers.get('Cache-Control')
  headers.set('Cache-Control', cacheControl?.includes('no-transform') ? 'no-store, no-transform' : 'no-store')
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(name, value)
  }
  if (options.varyAuth) {
    const vary = headers.get('Vary')
    if (!vary) headers.set('Vary', 'Authorization')
    else if (!vary.split(',').some((value) => value.trim().toLowerCase() === 'authorization')) {
      headers.set('Vary', `${vary}, Authorization`)
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

function textResponse(body: string, status: number, extraHeaders?: Record<string, string>): Response {
  return withSecurityHeaders(
    new Response(body, {
      status,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', ...extraHeaders },
    }),
  )
}

async function bearerMatches(header: string | null, expected: string): Promise<boolean> {
  const presented = header?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim()
  if (!presented) return false
  // Compare digests so the comparison is constant-time regardless of the presented length.
  const encoder = new TextEncoder()
  const [left, right] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(presented)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ])
  return crypto.subtle.timingSafeEqual(left, right)
}
