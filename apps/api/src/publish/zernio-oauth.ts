import { errorCode, ZERNIO_OAUTH_SCOPES, type CredentialMeta } from '@glimr/shared'
import type { SupabaseClient } from '@supabase/supabase-js'
import { USER_AGENT } from '../lib/fetch-text'
import { listZernioAccounts } from './networks'

/**
 * "Connect with Zernio": OAuth 2.0 with PKCE (docs.zernio.com/oauth/quickstart, checked
 * 2026-12-12). Glimr is one confidential client; its id and secret are a Glimr key
 * (admin space, "client_id:client_secret"). The access token is a Bearer token like an
 * API key and lasts an hour; refresh tokens rotate and expire 30 days after issue.
 */
export const ZERNIO_OAUTH = {
  authorize: 'https://zernio.com/oauth/authorize',
  token: 'https://zernio.com/api/oauth/token',
  revoke: 'https://zernio.com/api/oauth/revoke',
  issuer: 'https://zernio.com',
} as const

/** Refreshed this long before it expires, so a publish run never holds a dead token. */
const REFRESH_MARGIN_MS = 5 * 60_000

export interface OAuthClient {
  id: string
  secret: string
}

/** Tokens of a workspace, stored as its Zernio secret (JSON) in the Vault. */
export interface ZernioTokens {
  access_token: string
  refresh_token: string
  /** ISO time the access token expires. */
  expires_at: string
}

/** Glimr's client from its key "client_id:client_secret". */
export function parseClient(secret: string): OAuthClient | null {
  const at = secret.indexOf(':')
  if (at <= 0) return null
  const id = secret.slice(0, at).trim()
  const value = secret.slice(at + 1).trim()
  return id && value ? { id, secret: value } : null
}

/** OAuth tokens, or null for an API key pasted by the person. */
export function parseTokens(secret: string): ZernioTokens | null {
  if (!secret.startsWith('{')) return null
  try {
    const value = JSON.parse(secret) as Partial<ZernioTokens>
    return value.access_token && value.refresh_token && value.expires_at
      ? {
          access_token: value.access_token,
          refresh_token: value.refresh_token,
          expires_at: value.expires_at,
        }
      : null
  } catch {
    return null
  }
}

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

/** A new state and PKCE pair (S256) for one authorization. */
export async function pkcePair(): Promise<{ state: string; verifier: string; challenge: string }> {
  const random = (size: number) => base64url(crypto.getRandomValues(new Uint8Array(size)))
  const verifier = random(48)
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return { state: random(24), verifier, challenge: base64url(new Uint8Array(digest)) }
}

export function authorizeUrl(params: {
  clientId: string
  redirectUri: string
  state: string
  challenge: string
}): string {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    scope: ZERNIO_OAUTH_SCOPES,
    state: params.state,
    code_challenge: params.challenge,
    code_challenge_method: 'S256',
  })
  return `${ZERNIO_OAUTH.authorize}?${query}`
}

type TokenResult =
  | { ok: true; tokens: ZernioTokens }
  /** invalid_grant: the code or refresh token is spent, expired or revoked. */
  | { ok: false; reason: 'invalid_client' | 'invalid_grant' | 'unreachable' }

async function tokenCall(client: OAuthClient, fields: Record<string, string>, now: Date) {
  let res: Response
  try {
    res = await fetch(ZERNIO_OAUTH.token, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT,
      },
      body: new URLSearchParams({ ...fields, client_id: client.id, client_secret: client.secret }),
      signal: AbortSignal.timeout(30_000),
    })
  } catch {
    return { ok: false, reason: 'unreachable' } satisfies TokenResult
  }
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
    error?: string
  }
  if (!res.ok) {
    if (body.error === 'invalid_client') return { ok: false, reason: 'invalid_client' } as const
    if (body.error === 'invalid_grant') return { ok: false, reason: 'invalid_grant' } as const
    return { ok: false, reason: 'unreachable' } as const
  }
  if (!body.access_token || !body.refresh_token)
    return { ok: false, reason: 'unreachable' } as const
  const seconds = typeof body.expires_in === 'number' ? body.expires_in : 3600
  return {
    ok: true,
    tokens: {
      access_token: body.access_token,
      refresh_token: body.refresh_token,
      expires_at: new Date(now.getTime() + seconds * 1000).toISOString(),
    },
  } as const
}

export function exchangeCode(
  client: OAuthClient,
  params: { code: string; redirectUri: string; verifier: string },
  now = new Date(),
): Promise<TokenResult> {
  return tokenCall(
    client,
    {
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: params.redirectUri,
      code_verifier: params.verifier,
    },
    now,
  )
}

export function refreshTokens(
  client: OAuthClient,
  refreshToken: string,
  now = new Date(),
): Promise<TokenResult> {
  return tokenCall(client, { grant_type: 'refresh_token', refresh_token: refreshToken }, now)
}

/** Ends every token of an authorization. True when Zernio answered 200. */
export async function revokeTokens(client: OAuthClient, refreshToken: string): Promise<boolean> {
  try {
    const res = await fetch(ZERNIO_OAUTH.revoke, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT,
      },
      body: new URLSearchParams({
        token: refreshToken,
        client_id: client.id,
        client_secret: client.secret,
      }),
      signal: AbortSignal.timeout(30_000),
    })
    return res.ok
  } catch {
    return false
  }
}

/**
 * Checks Glimr's client for free: a refresh with a token that does not exist answers
 * invalid_grant when the client is right, invalid_client when it is not.
 */
export async function checkOAuthClient(secret: string): Promise<{
  status: 'ok' | 'invalid' | 'unchecked'
  detail: string | null
  meta?: CredentialMeta
}> {
  const client = parseClient(secret)
  if (!client) return { status: 'invalid', detail: 'invalid_key' }
  const result = await refreshTokens(client, 'glimr-client-check')
  if (!result.ok && result.reason === 'invalid_client')
    return { status: 'invalid', detail: 'invalid_key' }
  const meta = { client_id: client.id }
  return !result.ok && result.reason === 'unreachable'
    ? { status: 'unchecked', detail: 'provider_unreachable', meta }
    : { status: 'ok', detail: null, meta }
}

/** Glimr's client, read by a job (secret key). */
export async function oauthClient(db: SupabaseClient): Promise<OAuthClient | null> {
  const { data, error } = await db.rpc('platform_credentials_for_jobs')
  if (error) throw error
  const secret = ((data ?? []) as { provider: string; secret: string }[]).find(
    (k) => k.provider === 'zernio_oauth',
  )?.secret
  return secret ? parseClient(secret) : null
}

async function workspaceSecret(db: SupabaseClient, workspaceId: string) {
  const { data, error } = await db.rpc('workspace_credentials_for_jobs', {
    p_workspace_id: workspaceId,
  })
  if (error) throw error
  return ((data ?? []) as { provider: string; account: string; secret: string }[]).find(
    (k) => k.provider === 'zernio' && k.account === '',
  )?.secret
}

/**
 * The Bearer token of a workspace's Zernio credential, for a job: the API key as is, or
 * the OAuth access token, refreshed first when it is about to expire (`force`: always).
 * Null when the connection has ended: the credential is then marked invalid.
 */
export async function zernioToken(
  db: SupabaseClient,
  workspaceId: string,
  secret: string,
  options: { now?: Date; force?: boolean } = {},
): Promise<string | null> {
  const tokens = parseTokens(secret)
  if (!tokens) return secret
  const now = options.now ?? new Date()
  if (!options.force && Date.parse(tokens.expires_at) - now.getTime() > REFRESH_MARGIN_MS)
    return tokens.access_token

  const client = await oauthClient(db)
  const stillValid = Date.parse(tokens.expires_at) > now.getTime() ? tokens.access_token : null
  if (!client) return stillValid
  const result = await refreshTokens(client, tokens.refresh_token, now)
  if (!result.ok) {
    if (result.reason === 'invalid_grant') {
      const { error } = await db
        .from('workspace_credentials')
        .update({
          status: 'invalid',
          status_detail: errorCode('zernio_oauth_expired'),
          checked_at: now.toISOString(),
        })
        .eq('workspace_id', workspaceId)
        .eq('provider', 'zernio')
        .eq('account', '')
      if (error) throw error
      return null
    }
    return stillValid
  }
  const next = JSON.stringify(result.tokens)
  const { data: saved, error } = await db.rpc('set_zernio_oauth_for_jobs', {
    p_workspace_id: workspaceId,
    p_secret: next,
    p_previous: secret,
  })
  if (error) throw error
  if (saved === true) return result.tokens.access_token
  // Another run refreshed meanwhile: its tokens are the ones kept.
  const current = await workspaceSecret(db, workspaceId)
  return current ? (parseTokens(current)?.access_token ?? current) : null
}

interface RequestRow {
  state: string
  workspace_id: string
  created_by: string
  code_verifier: string
  redirect_uri: string
  code: string | null
  status: string
}

/**
 * Job: exchanges the code of an authorization (back from Zernio), lists the accounts it
 * reaches, then stores the tokens as the workspace's Zernio credential.
 */
export async function runZernioOAuth(db: SupabaseClient, state: string): Promise<string> {
  const { data: row, error } = await db
    .from('zernio_oauth_requests')
    .select('state, workspace_id, created_by, code_verifier, redirect_uri, code, status')
    .eq('state', state)
    .maybeSingle<RequestRow>()
  if (error) throw error
  if (!row || row.status !== 'exchanging' || !row.code) return 'skipped'
  const finish = async (status: 'done' | 'failed', failure: string | null) => {
    const { error: updateError } = await db
      .from('zernio_oauth_requests')
      .update({ status, error: failure, code: null, updated_at: new Date().toISOString() })
      .eq('state', state)
    if (updateError) throw updateError
  }

  const client = await oauthClient(db)
  if (!client) {
    await finish('failed', errorCode('zernio_oauth_unavailable'))
    return 'no_client'
  }
  const exchanged = await exchangeCode(client, {
    code: row.code,
    redirectUri: row.redirect_uri,
    verifier: row.code_verifier,
  })
  if (!exchanged.ok) {
    const failure =
      exchanged.reason === 'invalid_client'
        ? errorCode('zernio_oauth_unavailable')
        : exchanged.reason === 'invalid_grant'
          ? errorCode('zernio_oauth_expired')
          : errorCode('provider_error', 'zernio')
    await finish('failed', failure)
    return failure
  }

  const listed = await listZernioAccounts(exchanged.tokens.access_token)
  const now = new Date().toISOString()
  const meta: CredentialMeta = {
    oauth: true,
    accounts: listed.ok ? listed.accounts : [],
    refreshed_at: now,
  }
  const { error: saveError } = await db.rpc('set_zernio_oauth_for_jobs', {
    p_workspace_id: row.workspace_id,
    p_secret: JSON.stringify(exchanged.tokens),
    p_status: listed.ok ? 'ok' : 'unchecked',
    p_status_detail: listed.ok ? null : 'provider_unreachable',
    p_meta: meta,
    p_user_id: row.created_by,
  })
  if (saveError) throw saveError
  await finish('done', null)
  return 'connected'
}

/** Job: revokes at Zernio the authorizations of disconnected or replaced connections. */
export async function revokeZernioGrants(db: SupabaseClient): Promise<number> {
  const { data, error } = await db.rpc('zernio_revocations_for_jobs')
  if (error) throw error
  const grants = (data ?? []) as { secret_id: string; secret: string }[]
  if (!grants.length) return 0
  const client = await oauthClient(db)
  if (!client) return 0
  let revoked = 0
  for (const grant of grants) {
    const tokens = parseTokens(grant.secret)
    const done = tokens ? await revokeTokens(client, tokens.refresh_token) : true
    if (done) revoked++
    const { error: endError } = await db.rpc('end_zernio_revocation_for_jobs', {
      p_secret_id: grant.secret_id,
      p_done: done,
    })
    if (endError) throw endError
  }
  return revoked
}

/**
 * Daily: refreshes the connections not refreshed for a week, so that a workspace that
 * publishes nothing for a month keeps its connection (a refresh token lasts 30 days).
 */
export async function refreshIdleZernioTokens(db: SupabaseClient, now = new Date()) {
  const { data, error } = await db
    .from('workspace_credentials')
    .select('workspace_id')
    .eq('provider', 'zernio')
    .eq('account', '')
    .neq('status', 'invalid')
    .eq('meta->>oauth', 'true')
    .lt('updated_at', new Date(now.getTime() - 7 * 86_400_000).toISOString())
    .limit(100)
  if (error) throw error
  let refreshed = 0
  for (const { workspace_id } of (data ?? []) as { workspace_id: string }[]) {
    const secret = await workspaceSecret(db, workspace_id)
    if (secret && (await zernioToken(db, workspace_id, secret, { now, force: true }))) refreshed++
  }
  return refreshed
}
