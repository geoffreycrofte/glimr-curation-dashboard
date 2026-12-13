import type { SupabaseClient } from '@supabase/supabase-js'
import { stripeKeys } from './billing'
import { stripe } from './stripe'

/**
 * What a customer's Checkout asks of Stripe, for one price: a subscription billed without VAT,
 * Stripe Tax adding it from the address. Same options as the real checkout, so a price that
 * Stripe would refuse to a customer is refused here too. No customer, no workspace: paid by
 * mistake, the webhook finds no workspace to change.
 */
export function priceCheckSession(price: string, returnUrl: string) {
  return {
    mode: 'subscription',
    line_items: [{ price, quantity: 1 }],
    success_url: returnUrl,
    cancel_url: returnUrl,
    allow_promotion_codes: true,
    automatic_tax: { enabled: true },
    tax_id_collection: { enabled: true },
    billing_address_collection: 'required',
    locale: 'auto',
    metadata: { price_check: 'admin' },
  }
}

/** Job: opens the Checkout page of a price an admin wants to try (table price_checks). */
export async function runPriceCheck(db: SupabaseClient, id: string, fetchImpl = fetch) {
  const { data: row, error } = await db
    .from('price_checks')
    .select('id, price, return_url, status')
    .eq('id', id)
    .maybeSingle<{ id: string; price: string; return_url: string; status: string }>()
  if (error) throw error
  if (!row || row.status !== 'pending') return

  const finish = async (patch: { url: string } | { error: string }) => {
    const { error: updateError } = await db
      .from('price_checks')
      .update('url' in patch ? { status: 'ready', url: patch.url } : { status: 'failed', ...patch })
      .eq('id', id)
    if (updateError) throw updateError
  }

  const { secret } = await stripeKeys(db)
  if (!secret) return finish({ error: 'billing_not_configured' })
  const session = await stripe<{ url: string }>(
    secret,
    'POST',
    '/checkout/sessions',
    priceCheckSession(row.price, row.return_url),
    fetchImpl,
  )
  if (!session.ok) {
    console.warn(
      JSON.stringify({
        stripe: 'refused',
        priceCheck: id,
        status: session.status,
        code: session.error,
        message: session.message,
      }),
    )
    return finish({ error: `stripe_refused:${session.error}` })
  }
  return finish({ url: session.data.url })
}
