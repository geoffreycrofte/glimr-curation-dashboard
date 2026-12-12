import { errorCode } from '@glimr/shared'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import type { AppEnv } from '../env'
import { parseJson } from '../lib/validation'
import { authorizeUrl, pkcePair, ZERNIO_OAUTH } from '../publish/zernio-oauth'

/** Where Zernio sends the person back: a page of the board, on this same site. */
export const ZERNIO_CALLBACK_PATH = '/connections/zernio'

const callbackBody = z.object({
  state: z.string().min(32).max(128),
  code: z.string().min(1).max(500).optional(),
  error: z.string().max(200).optional(),
  iss: z.string().max(200).optional(),
})

/**
 * "Connect with Zernio", mounted under /workspaces (user's JWT, RLS). The request makes
 * the state and PKCE pair and builds the authorization address; the code is exchanged
 * by a job, which alone reads Glimr's client secret.
 */
export const zernioOAuth = new Hono<AppEnv>()
  /** Whether Glimr has an OAuth client at Zernio: the board shows the button then. */
  .get('/:workspaceId/zernio-oauth', async (c) => {
    const { data, error } = await c.var.db.rpc('zernio_oauth_client_id')
    if (error) throw error
    return c.json({ available: typeof data === 'string' && data.length > 0 })
  })

  .post('/:workspaceId/zernio-oauth/start', async (c) => {
    const { state, verifier, challenge } = await pkcePair()
    const redirectUri = `${new URL(c.req.url).origin}${ZERNIO_CALLBACK_PATH}`
    const { data: clientId, error } = await c.var.db.rpc('start_zernio_oauth', {
      p_workspace_id: c.req.param('workspaceId'),
      p_state: state,
      p_code_verifier: verifier,
      p_redirect_uri: redirectUri,
    })
    if (error?.code === '42501') throw new HTTPException(403, { message: 'owner_only' })
    if (error) throw error
    if (typeof clientId !== 'string' || !clientId)
      throw new HTTPException(409, { message: errorCode('zernio_oauth_unavailable') })
    return c.json({ url: authorizeUrl({ clientId, redirectUri, state, challenge }) })
  })

  /** Back from Zernio: the board hands over what the address carried. */
  .post('/:workspaceId/zernio-oauth/callback', async (c) => {
    const body = await parseJson(callbackBody, c.req.raw)
    if (body.error || !body.code)
      throw new HTTPException(422, { message: errorCode('zernio_oauth_denied') })
    // Mix-up defence: the code must come from Zernio's own authorization server.
    if (body.iss !== undefined && body.iss !== ZERNIO_OAUTH.issuer)
      throw new HTTPException(422, { message: errorCode('zernio_oauth_denied') })
    const { data, error } = await c.var.db.rpc('finish_zernio_oauth', {
      p_workspace_id: c.req.param('workspaceId'),
      p_state: body.state,
      p_code: body.code,
    })
    if (error?.code === '42501') throw new HTTPException(403, { message: 'owner_only' })
    if (error) throw error
    if (data !== true) throw new HTTPException(409, { message: errorCode('zernio_oauth_expired') })
    await c.env.JOBS.send({ type: 'zernio-oauth', state: body.state })
    return c.json({ state: body.state }, 202)
  })

  /** Where the exchange is: exchanging, done or failed (with its error code). */
  .get('/:workspaceId/zernio-oauth/:state', async (c) => {
    const { data, error } = await c.var.db
      .from('zernio_oauth_requests')
      .select('status, error')
      .eq('workspace_id', c.req.param('workspaceId'))
      .eq('state', c.req.param('state'))
      .maybeSingle()
    if (error) throw error
    if (!data) throw new HTTPException(404, { message: 'Not found' })
    return c.json(data)
  })
