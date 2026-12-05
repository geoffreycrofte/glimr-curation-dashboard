import { app } from './app'
import type { Env } from './env'
import { consumeJobs, type JobMessage } from './jobs/queue'
import { runScheduled } from './jobs/scheduled'
import { handleMcp, isMcpRequest, type ApiCall } from './mcp/server'
import { feeds } from './routes/feeds'
import { customDomainPages, pages } from './routes/pages'
import { isGlimrHost } from '@glimr/shared'

/**
 * MCP tools go through the board API, as the user: the same routes, checks and RLS.
 * Internal call, no network hop.
 */
function apiAs(token: string, env: Env, ctx: ExecutionContext): ApiCall {
  return async (method, path, body) => {
    const res = await app.request(
      `/api${path}`,
      {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      env,
      ctx,
    )
    const data = res.status === 204 ? null : await res.json().catch(() => null)
    return { ok: res.ok, status: res.status, data }
  }
}

export default {
  fetch(request, env, ctx) {
    const { hostname, pathname } = new URL(request.url)
    // A person's own domain (Pro): only their newsletter page lives there.
    if (!isGlimrHost(hostname)) return customDomainPages.fetch(request, env, ctx)
    // Public feeds live outside /api: no sign-in.
    if (pathname.startsWith('/feeds/')) return feeds.fetch(request, env, ctx)
    // Public newsletter pages, rendered here: link previews need real HTML.
    if (pathname.startsWith('/n/')) return pages.fetch(request, env, ctx)
    // MCP server for Claude, signed in with OAuth (Supabase Auth).
    if (isMcpRequest(pathname)) return handleMcp(request, env, (token) => apiAs(token, env, ctx))
    if (pathname === '/api' || pathname.startsWith('/api/')) return app.fetch(request, env, ctx)
    // Everything else is the board (static files, single-page app fallback). The Worker
    // runs first for every path so that custom domains never get the board.
    return env.ASSETS.fetch(request)
  },
  scheduled(controller, env, ctx) {
    ctx.waitUntil(runScheduled(controller, env))
  },
  queue: consumeJobs,
} satisfies ExportedHandler<Env, JobMessage>
