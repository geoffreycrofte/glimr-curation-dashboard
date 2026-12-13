import { ADDON_KEYS, addonQuantities, type AddonKey } from '@glimr/shared'
import type { SupabaseClient } from '@supabase/supabase-js'
import { stripe, type StripeResult, type StripeSubscription } from './stripe'

/** What the pricing page and the profile show of an add-on. */
export const ADDON_PUBLIC_COLUMNS =
  'key, topics, social_accounts, members, monthly_tokens, monthly_images, monthly_searches, max_quantity, price_month_eur, price_year_eur'
export const ADDON_COLUMNS = `${ADDON_PUBLIC_COLUMNS}, stripe_price_month, stripe_price_year, updated_at`

export interface AddonPrices {
  key: AddonKey
  stripe_price_month: string | null
  stripe_price_year: string | null
}

export async function addonPrices(db: SupabaseClient): Promise<AddonPrices[]> {
  const { data, error } = await db
    .from('addons')
    .select('key, stripe_price_month, stripe_price_year')
    .returns<AddonPrices[]>()
  if (error) throw error
  return data ?? []
}

/** Units of each add-on on a subscription, read from its items' prices. */
export function addonsOfSubscription(
  sub: Pick<StripeSubscription, 'items'>,
  prices: AddonPrices[],
): Record<AddonKey, number> {
  const out = addonQuantities({})
  for (const item of sub.items.data) {
    const addon = prices.find(
      (p) => p.stripe_price_month === item.price.id || p.stripe_price_year === item.price.id,
    )
    if (addon) out[addon.key] += item.quantity ?? 1
  }
  return out
}

/**
 * The subscription's items for new add-on quantities: an item's quantity changes, an item
 * appears (at the price of the subscription's period) or goes away. Null: a price is not set
 * in the admin space.
 */
export function addonItems(
  sub: Pick<StripeSubscription, 'items'>,
  prices: AddonPrices[],
  interval: 'month' | 'year',
  next: Record<AddonKey, number>,
): Record<string, unknown>[] | null {
  const items: Record<string, unknown>[] = []
  for (const key of ADDON_KEYS) {
    const addon = prices.find((p) => p.key === key)
    const ids = [addon?.stripe_price_month, addon?.stripe_price_year].filter(Boolean)
    const existing = sub.items.data.filter((i) => ids.includes(i.price.id))
    const quantity = next[key]
    const [first, ...others] = existing
    // A second item of the same add-on should not exist: it goes away.
    for (const extra of others) items.push({ id: extra.id, deleted: true })
    if (first) {
      if (quantity === 0) items.push({ id: first.id, deleted: true })
      else if ((first.quantity ?? 1) !== quantity) items.push({ id: first.id, quantity })
      continue
    }
    if (quantity === 0) continue
    const price = interval === 'year' ? addon?.stripe_price_year : addon?.stripe_price_month
    if (!price) return null
    items.push({ price, quantity })
  }
  return items
}

/**
 * Job: changes the add-ons on the workspace's subscription. The prorated difference is
 * invoiced at once; a refused payment changes nothing. The new units apply right away (the
 * webhook then confirms them).
 */
export async function runAddonsRequest(
  db: SupabaseClient,
  secret: string,
  row: {
    workspace_id: string
    addons: Record<string, number> | null
    workspace: { stripe_subscription_id: string | null; billing_interval: string | null }
  },
  fetchImpl: typeof fetch,
): Promise<{ ok: true } | { ok: false; error: string; refused?: StripeResult<unknown> }> {
  const subscriptionId = row.workspace.stripe_subscription_id
  if (!subscriptionId) return { ok: false, error: 'addons_unavailable' }
  const current = await stripe<StripeSubscription>(
    secret,
    'GET',
    `/subscriptions/${subscriptionId}`,
    {},
    fetchImpl,
  )
  if (!current.ok) return { ok: false, error: `stripe_refused:${current.error}`, refused: current }
  const prices = await addonPrices(db)
  const interval = row.workspace.billing_interval === 'year' ? 'year' : 'month'
  const items = addonItems(current.data, prices, interval, addonQuantities(row.addons))
  if (!items) return { ok: false, error: 'billing_not_configured' }
  let sub = current.data
  if (items.length) {
    const updated = await stripe<StripeSubscription>(
      secret,
      'POST',
      `/subscriptions/${subscriptionId}`,
      {
        items,
        proration_behavior: 'always_invoice',
        payment_behavior: 'error_if_incomplete',
      },
      fetchImpl,
    )
    if (!updated.ok)
      return { ok: false, error: `stripe_refused:${updated.error}`, refused: updated }
    sub = updated.data
  }
  const { error } = await db.rpc('set_workspace_addons_for_jobs', {
    p_workspace_id: row.workspace_id,
    p_addons: addonsOfSubscription(sub, prices),
  })
  if (error) throw error
  return { ok: true }
}
