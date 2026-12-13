import { createClient } from '@supabase/supabase-js'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { AppEnv } from './env'
import { ADDON_KEYS } from '@glimr/shared'
import { ADDON_PUBLIC_COLUMNS } from './billing/addons'
import { handleStripeWebhook } from './billing/billing'
import { jobClient } from './jobs/client'
import { requireUser } from './middleware/auth'
import { accessRequests } from './routes/access-requests'
import { account } from './routes/account'
import { admin } from './routes/admin'
import { credentials } from './routes/credentials'
import { me } from './routes/me'
import { sources } from './routes/sources'
import { diffusion } from './routes/diffusion'
import { newsletter } from './routes/newsletter'
import { onboarding } from './routes/onboarding'
import { compositions } from './routes/compositions'
import { voice } from './routes/voice'
import { search } from './routes/search'
import { series } from './routes/series'
import { zernioPlatform } from './routes/zernio-platform'
import { zernioOAuth } from './routes/zernio-oauth'
import { topics } from './routes/topics'
import { workspaces } from './routes/workspaces'

export const app = new Hono<AppEnv>().basePath('/api')

app.get('/health', (c) => c.json({ ok: true }))

// Without sign-in: the health check, and access requests (people without an account).
const PUBLIC_PATHS = new Set([
  '/api/health',
  '/api/access-requests',
  '/api/stripe/webhook',
  '/api/plans',
  '/api/addons',
])
app.use('/*', async (c, next) => (PUBLIC_PATHS.has(c.req.path) ? next() : requireUser(c, next)))
app.route('/access-requests', accessRequests)
// The offers and their prices, for the pricing page (no sign-in, read with the public key).
app.get('/plans', async (c) => {
  const db = createClient(c.env.SUPABASE_URL, c.env.SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await db
    .from('plans')
    .select(
      'key, max_topics, max_social_accounts, monthly_tokens, max_members, monthly_images, monthly_searches, price_month_eur, price_year_eur, trial_tokens, addons_allowed',
    )
  if (error) throw error
  return c.json(data)
})
// The add-ons and their prices, for the pricing page and the profile.
app.get('/addons', async (c) => {
  const db = createClient(c.env.SUPABASE_URL, c.env.SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await db.from('addons').select(ADDON_PUBLIC_COLUMNS)
  if (error) throw error
  return c.json(ADDON_KEYS.map((key) => data.find((a) => a.key === key)).filter(Boolean))
})

// Stripe calls it, not a person: the signature proves it, then the job client applies it.
app.post('/stripe/webhook', async (c) => {
  const result = await handleStripeWebhook(
    jobClient(c.env),
    await c.req.text(),
    c.req.header('stripe-signature') ?? null,
  )
  if (result.outcome !== 'ignored') console.log(JSON.stringify({ stripe: result.outcome }))
  return c.json({ received: result.status === 200, outcome: result.outcome }, result.status as 200)
})
/** Sign-up links Glimr recommends for the services a workspace pays itself (affiliate). */
app.get('/affiliate-links', async (c) => {
  const { data, error } = await c.var.db.rpc('affiliate_links')
  if (error) throw error
  return c.json(data ?? {})
})
app.route('/me', me)
app.route('/account', account)
app.route('/admin', admin)
app.route('/workspaces', workspaces)
app.route('/workspaces', zernioPlatform)
app.route('/workspaces', zernioOAuth)
app.route('/onboarding', onboarding)
app.route('/topics', topics)
app.route('/topics', diffusion)
app.route('/topics', newsletter)
app.route('/topics', compositions)
app.route('/topics', voice)
app.route('/topics', search)
app.route('/topics', series)
app.route('/topics/:topicId/sources', sources)
app.route('/workspaces/:workspaceId/credentials', credentials)

app.notFound((c) => c.json({ error: 'Not found' }, 404))

app.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status)
  // Postgres check_violation raised by database guards (e.g. a forbidden status transition).
  if ((err as { code?: string }).code === '23514') return c.json({ error: err.message }, 409)
  console.error(err)
  return c.json({ error: 'Internal error' }, 500)
})
