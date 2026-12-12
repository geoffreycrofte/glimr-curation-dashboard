import type { SupabaseClient } from '@supabase/supabase-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  authorizeUrl,
  checkOAuthClient,
  parseClient,
  parseTokens,
  pkcePair,
  runZernioOAuth,
  zernioToken,
} from './zernio-oauth'

afterEach(() => vi.unstubAllGlobals())

const base64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

function stubFetch(handler: (url: string, form: URLSearchParams) => Response) {
  const calls: { url: string; form: URLSearchParams }[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const form = new URLSearchParams(init.body instanceof URLSearchParams ? init.body : '')
    calls.push({ url, form })
    return handler(url, form)
  })
  return calls
}

const client = 'late_cid_abc:s3cret'
const tokens = (expires_at: string, refresh = 'late_rt_1') =>
  JSON.stringify({ access_token: 'late_at_1', refresh_token: refresh, expires_at })

/** A job client: Glimr's keys, the workspace's secret, and what was written. */
function fakeDb(options: { secret?: string; saved?: boolean; request?: unknown } = {}) {
  const rpcs: { name: string; args: unknown }[] = []
  const updates: { table: string; fields: Record<string, unknown> }[] = []
  const ok = <T>(data: T) => Promise.resolve({ data, error: null })
  const chain = (table: string) => {
    const query = {
      select: () => query,
      eq: () => query,
      maybeSingle: () => ok(options.request ?? null),
      update: (fields: Record<string, unknown>) => (updates.push({ table, fields }), query),
      then: (resolve: (v: unknown) => void) => resolve({ data: null, error: null }),
    }
    return query
  }
  const db = {
    from: chain,
    rpc: (name: string, args: unknown) => {
      rpcs.push({ name, args })
      if (name === 'platform_credentials_for_jobs')
        return ok([{ provider: 'zernio_oauth', secret: client }])
      if (name === 'workspace_credentials_for_jobs')
        return ok([{ provider: 'zernio', account: '', secret: options.secret }])
      if (name === 'set_zernio_oauth_for_jobs') return ok(options.saved ?? true)
      return ok(null)
    },
  } as unknown as SupabaseClient
  return { db, rpcs, updates }
}

describe('Connect with Zernio', () => {
  it('makes a state and an S256 challenge of its verifier', async () => {
    const { state, verifier, challenge } = await pkcePair()
    expect(state.length).toBeGreaterThanOrEqual(32)
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{64}$/)
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
    expect(challenge).toBe(base64url(digest))
  })

  it('sends the person to Zernio’s consent screen with PKCE and the scopes Glimr needs', () => {
    const url = new URL(
      authorizeUrl({
        clientId: 'late_cid_abc',
        redirectUri: 'https://glimr.cc/connections/zernio',
        state: 's'.repeat(32),
        challenge: 'c',
      }),
    )
    expect(url.origin + url.pathname).toBe('https://zernio.com/oauth/authorize')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: 'late_cid_abc',
      redirect_uri: 'https://glimr.cc/connections/zernio',
      scope: 'posts:read posts:write accounts:read',
      state: 's'.repeat(32),
      code_challenge: 'c',
      code_challenge_method: 'S256',
    })
  })

  it('reads Glimr’s client and tells tokens from an API key', () => {
    expect(parseClient(client)).toEqual({ id: 'late_cid_abc', secret: 's3cret' })
    expect(parseClient('no-colon')).toBeNull()
    expect(parseTokens('sk_live_key')).toBeNull()
    expect(parseTokens(tokens('2026-12-12T10:00:00Z'))).toMatchObject({ access_token: 'late_at_1' })
  })

  it('checks Glimr’s client with a refresh that cannot work', async () => {
    stubFetch(() => Response.json({ error: 'invalid_grant' }, { status: 400 }))
    expect(await checkOAuthClient(client)).toEqual({
      status: 'ok',
      detail: null,
      meta: { client_id: 'late_cid_abc' },
    })
    stubFetch(() => Response.json({ error: 'invalid_client' }, { status: 401 }))
    expect(await checkOAuthClient(client)).toMatchObject({ status: 'invalid' })
  })
})

describe('zernioToken', () => {
  const now = new Date('2026-12-12T09:00:00Z')

  it('gives an API key as is, and a token far from expiry without a call', async () => {
    const calls = stubFetch(() => Response.json({}))
    const { db } = fakeDb()
    expect(await zernioToken(db, 'ws-1', 'sk_live_key', { now })).toBe('sk_live_key')
    expect(await zernioToken(db, 'ws-1', tokens('2026-12-12T10:00:00Z'), { now })).toBe('late_at_1')
    expect(calls).toHaveLength(0)
  })

  it('refreshes a token about to expire and stores the new pair over the old one', async () => {
    const calls = stubFetch(() =>
      Response.json({ access_token: 'late_at_2', refresh_token: 'late_rt_2', expires_in: 3600 }),
    )
    const old = tokens('2026-12-12T09:02:00Z')
    const { db, rpcs } = fakeDb({ secret: old })
    expect(await zernioToken(db, 'ws-1', old, { now })).toBe('late_at_2')
    expect(Object.fromEntries(calls[0]!.form)).toEqual({
      grant_type: 'refresh_token',
      refresh_token: 'late_rt_1',
      client_id: 'late_cid_abc',
      client_secret: 's3cret',
    })
    const save = rpcs.find((r) => r.name === 'set_zernio_oauth_for_jobs')!.args as Record<
      string,
      string
    >
    expect(save.p_previous).toBe(old)
    expect(JSON.parse(save.p_secret!)).toEqual({
      access_token: 'late_at_2',
      refresh_token: 'late_rt_2',
      expires_at: '2026-12-12T10:00:00.000Z',
    })
  })

  it('takes the tokens another run stored meanwhile', async () => {
    stubFetch(() =>
      Response.json({ access_token: 'late_at_2', refresh_token: 'late_rt_2', expires_in: 3600 }),
    )
    const old = tokens('2026-12-12T09:02:00Z')
    const theirs = JSON.stringify({
      access_token: 'late_at_3',
      refresh_token: 'late_rt_3',
      expires_at: '2026-12-12T10:00:00Z',
    })
    const { db } = fakeDb({ secret: theirs, saved: false })
    expect(await zernioToken(db, 'ws-1', old, { now })).toBe('late_at_3')
  })

  it('marks the connection ended when Zernio refuses the refresh token', async () => {
    stubFetch(() => Response.json({ error: 'invalid_grant' }, { status: 400 }))
    const { db, updates } = fakeDb()
    expect(await zernioToken(db, 'ws-1', tokens('2026-12-12T08:00:00Z'), { now })).toBeNull()
    expect(updates[0]).toMatchObject({
      table: 'workspace_credentials',
      fields: { status: 'invalid', status_detail: 'zernio_oauth_expired' },
    })
  })
})

describe('runZernioOAuth', () => {
  const request = {
    state: 's'.repeat(32),
    workspace_id: 'ws-1',
    created_by: 'u1',
    code_verifier: 'v'.repeat(64),
    redirect_uri: 'https://glimr.cc/connections/zernio',
    code: 'late_ac_1',
    status: 'exchanging',
  }

  it('exchanges the code with the verifier, lists the accounts and stores the tokens', async () => {
    const calls = stubFetch((url) =>
      url.endsWith('/oauth/token')
        ? Response.json({ access_token: 'late_at_1', refresh_token: 'late_rt_1', expires_in: 3600 })
        : Response.json({
            data: [{ id: 'a1', platform: 'linkedin', username: 'acme', status: 'connected' }],
            pagination: { nextCursor: null, hasMore: false },
          }),
    )
    const { db, rpcs, updates } = fakeDb({ request })
    expect(await runZernioOAuth(db, request.state)).toBe('connected')
    expect(Object.fromEntries(calls[0]!.form)).toMatchObject({
      grant_type: 'authorization_code',
      code: 'late_ac_1',
      redirect_uri: 'https://glimr.cc/connections/zernio',
      code_verifier: 'v'.repeat(64),
    })
    const save = rpcs.find((r) => r.name === 'set_zernio_oauth_for_jobs')!.args as Record<
      string,
      unknown
    >
    expect(save).toMatchObject({
      p_workspace_id: 'ws-1',
      p_status: 'ok',
      p_user_id: 'u1',
      p_meta: { oauth: true, accounts: [{ id: 'a1', platform: 'linkedin', username: 'acme' }] },
    })
    expect(save.p_previous).toBeUndefined()
    expect(updates.at(-1)).toMatchObject({ fields: { status: 'done', error: null, code: null } })
  })

  it('fails a spent code, and skips a request not waiting for an exchange', async () => {
    stubFetch(() => Response.json({ error: 'invalid_grant' }, { status: 400 }))
    const { db, updates } = fakeDb({ request })
    expect(await runZernioOAuth(db, request.state)).toBe('zernio_oauth_expired')
    expect(updates.at(-1)).toMatchObject({ fields: { status: 'failed' } })
    const done = fakeDb({ request: { ...request, status: 'done' } })
    expect(await runZernioOAuth(done.db, request.state)).toBe('skipped')
  })
})
