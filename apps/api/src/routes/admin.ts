import {
  ADDON_KEYS,
  PLANS,
  PLATFORM_PROVIDERS,
  PROVIDERS,
  type PlatformProvider,
} from '@glimr/shared'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import type { AppEnv } from '../env'
import { checkCredential } from '../lib/check-credential'
import { checkResendKey } from '../lib/resend'
import { ADDON_COLUMNS } from '../billing/addons'
import { checkStripeKey } from '../billing/stripe'
import { checkCloudflareKey } from '../newsletter/domains'
import { checkOAuthClient } from '../publish/zernio-oauth'
import { parseJson } from '../lib/validation'

const KEY_COLUMNS = 'provider, hint, status, status_detail, checked_at, updated_at'
const SETTINGS_COLUMNS =
  'onboarding_credit_usd, monthly_cap_usd, email_from, site_url, affiliate_links, updated_at'
const REQUEST_COLUMNS =
  'id, name, email, motivation, lang, status, notified_at, notify_error, handled_at, created_at'

const keyBody = z.object({ secret: z.string().trim().min(8).max(500) })
const settingsBody = z
  .object({
    onboarding_credit_usd: z.number().min(0).max(100),
    monthly_cap_usd: z.number().min(0).max(100_000),
    /** Sender of the service emails: "Glimr <noreply@example.org>" on a Resend domain. */
    email_from: z.union([
      z.literal(''),
      z
        .string()
        .trim()
        .max(200)
        .regex(/^[^<>]*<?[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+>?$/),
    ]),
    /** Address of the board, for the links of the e-mails sent by scheduled jobs. */
    site_url: z
      .string()
      .trim()
      .regex(/^https?:\/\/[^/]+$/),
    /** Affiliate sign-up link per service ('' : none). */
    affiliate_links: z.partialRecord(
      z.enum(PROVIDERS),
      z.union([
        z.literal(''),
        z
          .string()
          .trim()
          .max(500)
          .regex(/^https:\/\/\S+$/),
      ]),
    ),
  })
  .partial()
const priceCheckBody = z.object({
  price: z
    .string()
    .trim()
    .regex(/^price_[A-Za-z0-9]+$/),
  /** A path of the board, where Stripe sends the admin back. */
  return_path: z
    .string()
    .regex(/^\/[^/\\]/)
    .max(500),
})
const handleBody = z.object({ status: z.enum(['new', 'accepted', 'declined']) })
const limitsBody = z.object({
  max_topics: z.number().int().min(1).max(1000).nullable(),
  max_social_accounts: z.number().int().min(1).max(1000).nullable(),
  monthly_tokens: z.number().int().min(1).max(10_000_000_000).nullable(),
  max_members: z.number().int().min(1).max(1000).nullable(),
  monthly_images: z.number().int().min(0).max(100_000).nullable(),
  monthly_searches: z.number().int().min(1).max(1_000_000).nullable(),
})
const stripePriceId = z.union([z.string().regex(/^price_[A-Za-z0-9]+$/), z.literal('')])
const planBody = limitsBody.extend({
  addons_allowed: z.boolean(),
  price_month_eur: z.number().min(0).max(100_000).nullable(),
  price_year_eur: z.number().min(0).max(1_000_000).nullable(),
  stripe_price_month: stripePriceId,
  stripe_price_year: stripePriceId,
  trial_tokens: z.number().int().min(1).max(10_000_000_000).nullable(),
})
const PLAN_COLUMNS =
  'key, max_topics, max_social_accounts, monthly_tokens, max_members, monthly_images, monthly_searches, addons_allowed, price_month_eur, price_year_eur, stripe_price_month, stripe_price_year, trial_tokens, updated_at'
const addonBody = z.object({
  topics: z.number().int().min(0).max(1000),
  social_accounts: z.number().int().min(0).max(1000),
  members: z.number().int().min(0).max(1000),
  monthly_tokens: z.number().int().min(0).max(10_000_000_000),
  monthly_images: z.number().int().min(0).max(100_000),
  monthly_searches: z.number().int().min(0).max(1_000_000),
  max_quantity: z.number().int().min(1).max(1000),
  price_month_eur: z.number().min(0).max(100_000).nullable(),
  price_year_eur: z.number().min(0).max(1_000_000).nullable(),
  stripe_price_month: stripePriceId,
  stripe_price_year: stripePriceId,
})
const workspacePlanBody = z.object({
  plan: z.enum(PLANS),
  /** Only for the custom plan. */
  limits: limitsBody.partial().default({}),
})
const giftBody = z.object({
  plan: z.enum(['essential', 'pro']),
  /** End of the gift; null: no end. */
  until: z.iso.datetime({ offset: true }).nullable(),
})
const usageQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) })

function platformProvider(value: string): PlatformProvider {
  if (!(PLATFORM_PROVIDERS as readonly string[]).includes(value))
    throw new HTTPException(404, { message: 'Unknown provider' })
  return value as PlatformProvider
}

/**
 * Administration of Glimr, mounted under /admin: Glimr's own keys and the cost centre of what
 * Glimr pays. Platform admins only (a list changed in SQL); anyone else gets a 404, as if
 * the space did not exist. The database checks the role again in every function.
 */
export const admin = new Hono<AppEnv>()
  .use('/*', async (c, next) => {
    const { data, error } = await c.var.db.rpc('is_platform_admin')
    if (error) throw error
    if (data !== true) throw new HTTPException(404, { message: 'Not found' })
    await next()
  })

  .get('/credentials', async (c) => {
    const { data, error } = await c.var.db.from('platform_credentials').select(KEY_COLUMNS)
    if (error) throw error
    return c.json(data)
  })

  /** Checks the key with the provider (free call), then stores it in Supabase Vault. */
  .put('/credentials/:provider', async (c) => {
    const provider = platformProvider(c.req.param('provider'))
    const { secret } = await parseJson(keyBody, c.req.raw)
    const check =
      provider === 'resend'
        ? await checkResendKey(secret)
        : provider === 'stripe'
          ? await checkStripeKey(secret)
          : provider === 'cloudflare'
            ? await checkCloudflareKey(secret)
            : provider === 'zernio_oauth'
              ? await checkOAuthClient(secret)
              : provider === 'stripe_webhook'
                ? // A signing secret has nothing to call: it proves itself on the first event.
                  { status: 'unchecked' as const, detail: 'no_free_check' }
                : await checkCredential(provider, secret)
    if (check.status === 'invalid')
      throw new HTTPException(422, { message: `invalid_credential:${provider}` })
    const { error } = await c.var.db.rpc('set_platform_credential', {
      p_provider: provider,
      p_secret: secret,
      p_status: check.status,
      p_status_detail: check.detail,
      p_meta: 'meta' in check ? (check.meta ?? {}) : {},
    })
    if (error) throw error
    const { data, error: readError } = await c.var.db
      .from('platform_credentials')
      .select(KEY_COLUMNS)
      .eq('provider', provider)
      .single()
    if (readError) throw readError
    return c.json(data)
  })

  .delete('/credentials/:provider', async (c) => {
    const { error } = await c.var.db.rpc('delete_platform_credential', {
      p_provider: platformProvider(c.req.param('provider')),
    })
    if (error) throw error
    return c.body(null, 204)
  })

  .get('/settings', async (c) => {
    const { data, error } = await c.var.db
      .from('platform_settings')
      .select(SETTINGS_COLUMNS)
      .single()
    if (error) throw error
    return c.json(data)
  })

  .patch('/settings', async (c) => {
    const body = await parseJson(settingsBody, c.req.raw)
    const { data, error } = await c.var.db
      .from('platform_settings')
      .update({ ...body, updated_at: new Date().toISOString(), updated_by: c.var.user.id })
      .eq('id', true)
      .select(SETTINGS_COLUMNS)
      .single()
    if (error) throw error
    return c.json(data)
  })

  /** What Glimr paid during a calendar month (UTC), per workspace, service and operation. */
  .get('/usage', async (c) => {
    const query = usageQuery.safeParse(c.req.query())
    if (!query.success) throw new HTTPException(400, { message: 'invalid_config' })
    const [year, month] = query.data.month.split('-').map(Number) as [number, number]
    const from = new Date(Date.UTC(year, month - 1, 1))
    const to = new Date(Date.UTC(year, month, 1))
    const { data, error } = await c.var.db.rpc('platform_usage', {
      p_from: from.toISOString(),
      p_to: to.toISOString(),
    })
    if (error) throw error
    return c.json(data)
  })

  /** Per workspace over a calendar month (UTC): calls, costs and posts, for cost per post. */
  .get('/workspace-stats', async (c) => {
    const query = usageQuery.safeParse(c.req.query())
    if (!query.success) throw new HTTPException(400, { message: 'invalid_config' })
    const [year, month] = query.data.month.split('-').map(Number) as [number, number]
    const { data, error } = await c.var.db.rpc('platform_workspace_stats', {
      p_from: new Date(Date.UTC(year, month - 1, 1)).toISOString(),
      p_to: new Date(Date.UTC(year, month, 1)).toISOString(),
    })
    if (error) throw error
    return c.json(data)
  })

  /** The offers and their limits. */
  .get('/plans', async (c) => {
    const { data, error } = await c.var.db.from('plans').select(PLAN_COLUMNS)
    if (error) throw error
    return c.json(PLANS.map((key) => data.find((p) => p.key === key)).filter(Boolean))
  })

  /** Limits of an offer (custom excepted: set per workspace). */
  .patch('/plans/:key', async (c) => {
    const key = c.req.param('key')
    if (!(PLANS as readonly string[]).includes(key) || key === 'custom')
      throw new HTTPException(404, { message: 'Plan not found' })
    const body = await parseJson(planBody, c.req.raw)
    const { data, error } = await c.var.db
      .from('plans')
      .update({ ...body, updated_at: new Date().toISOString(), updated_by: c.var.user.id })
      .eq('key', key)
      .select(PLAN_COLUMNS)
      .maybeSingle()
    if (error) throw error
    // RLS: only platform admins update plans; anyone else updates nothing.
    if (!data) throw new HTTPException(404, { message: 'Plan not found' })
    return c.json(data)
  })

  /** The add-ons, their contents and their prices. */
  .get('/addons', async (c) => {
    const { data, error } = await c.var.db.from('addons').select(ADDON_COLUMNS)
    if (error) throw error
    return c.json(ADDON_KEYS.map((key) => data.find((a) => a.key === key)).filter(Boolean))
  })

  .patch('/addons/:key', async (c) => {
    const key = c.req.param('key')
    if (!(ADDON_KEYS as readonly string[]).includes(key))
      throw new HTTPException(404, { message: 'Add-on not found' })
    const body = await parseJson(addonBody, c.req.raw)
    const { data, error } = await c.var.db
      .from('addons')
      .update({
        ...body,
        stripe_price_month: body.stripe_price_month || null,
        stripe_price_year: body.stripe_price_year || null,
        updated_at: new Date().toISOString(),
        updated_by: c.var.user.id,
      })
      .eq('key', key)
      .select(ADDON_COLUMNS)
      .maybeSingle()
    if (error) throw error
    // RLS: only platform admins update add-ons.
    if (!data) throw new HTTPException(404, { message: 'Add-on not found' })
    return c.json(data)
  })

  /**
   * Tries a Stripe price as a customer would: a job opens its Checkout page with Glimr's key
   * (never paid). The request is recorded with RLS (platform admins only).
   */
  .post('/price-checks', async (c) => {
    const body = await parseJson(priceCheckBody, c.req.raw)
    const { data, error } = await c.var.db
      .from('price_checks')
      .insert({ price: body.price, return_url: `${new URL(c.req.url).origin}${body.return_path}` })
      .select('id')
      .single()
    if (error) throw error
    await c.env.JOBS.send({ type: 'price-check', checkId: data.id })
    return c.json({ id: data.id, status: 'pending' }, 202)
  })

  .get('/price-checks/:checkId', async (c) => {
    const { data, error } = await c.var.db
      .from('price_checks')
      .select('id, status, url, error')
      .eq('id', c.req.param('checkId'))
      .maybeSingle()
    if (error) throw error
    if (!data) throw new HTTPException(404, { message: 'Not found' })
    return c.json(data)
  })

  /** Sets a workspace's offer (until payment does it). */
  .put('/workspaces/:workspaceId/plan', async (c) => {
    const body = await parseJson(workspacePlanBody, c.req.raw)
    const { error } = await c.var.db.rpc('set_workspace_plan', {
      p_workspace_id: c.req.param('workspaceId'),
      p_plan: body.plan,
      p_limits: body.limits,
    })
    if (error?.code === 'P0002') throw new HTTPException(404, { message: 'Workspace not found' })
    if (error) throw error
    return c.json({ plan: body.plan })
  })

  /** Gives a workspace an offer, until a date or with no end. */
  .put('/workspaces/:workspaceId/gift', async (c) => {
    const body = await parseJson(giftBody, c.req.raw)
    if (body.until && Date.parse(body.until) <= Date.now())
      throw new HTTPException(400, { message: 'The end of the gift must be in the future' })
    const { error } = await c.var.db.rpc('admin_gift_plan', {
      p_workspace_id: c.req.param('workspaceId'),
      p_plan: body.plan,
      p_until: body.until,
    })
    if (error?.code === 'P0002') throw new HTTPException(404, { message: 'Workspace not found' })
    if (error?.code === '22023') throw new HTTPException(400, { message: error.message })
    if (error) throw error
    return c.json(body)
  })

  /** Ends a gift: the workspace goes back to its offer. */
  .delete('/workspaces/:workspaceId/gift', async (c) => {
    const { error } = await c.var.db.rpc('admin_end_plan_gift', {
      p_workspace_id: c.req.param('workspaceId'),
    })
    if (error) throw error
    return c.json({ ok: true })
  })

  /** Access requests, newest first (the last 200). */
  .get('/access-requests', async (c) => {
    const { data, error } = await c.var.db
      .from('access_requests')
      .select(REQUEST_COLUMNS)
      .order('created_at', { ascending: false })
      .limit(200)
    if (error) throw error
    return c.json(data)
  })

  /** Marks a request as accepted or declined (the invitation itself is sent from Supabase). */
  .patch('/access-requests/:id', async (c) => {
    const { status } = await parseJson(handleBody, c.req.raw)
    const handled = status !== 'new'
    const { data, error } = await c.var.db
      .from('access_requests')
      .update({
        status,
        handled_at: handled ? new Date().toISOString() : null,
        handled_by: handled ? c.var.user.id : null,
      })
      .eq('id', c.req.param('id'))
      .select(REQUEST_COLUMNS)
      .maybeSingle()
    if (error) throw error
    if (!data) throw new HTTPException(404, { message: 'Not found' })
    return c.json(data)
  })

  /** Requests made from the product (another network, a coming tool), newest first. */
  /** Workspaces, and whether their LinkedIn and Facebook go through Glimr's Zernio. */
  .get('/workspaces', async (c) => {
    const { data, error } = await c.var.db.rpc('admin_workspaces')
    if (error) throw error
    return c.json(data)
  })

  .put('/workspaces/:id/zernio-platform', async (c) => {
    const { enabled } = await parseJson(z.object({ enabled: z.boolean() }), c.req.raw)
    const { error } = await c.var.db.rpc('set_zernio_platform', {
      p_workspace_id: c.req.param('id'),
      p_enabled: enabled,
    })
    if (error) throw error
    return c.json({ enabled })
  })

  .get('/feature-requests', async (c) => {
    const { data, error } = await c.var.db
      .from('feature_requests')
      .select('id, kind, subject, status, created_at, workspace:workspaces (name)')
      .order('created_at', { ascending: false })
      .limit(300)
    if (error) throw error
    return c.json(data)
  })

  .patch('/feature-requests/:id', async (c) => {
    const { status } = await parseJson(
      z.object({ status: z.enum(['new', 'planned', 'answered', 'declined']) }),
      c.req.raw,
    )
    const { data, error } = await c.var.db
      .from('feature_requests')
      .update({ status })
      .eq('id', c.req.param('id'))
      .select('id, status')
      .maybeSingle()
    if (error) throw error
    if (!data) throw new HTTPException(404, { message: 'Not found' })
    return c.json(data)
  })
