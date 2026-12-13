import type { AddonKey, BillingInterval, Plan } from '@glimr/shared'
import { api, ApiError } from './api'

/**
 * Opens a Stripe page (subscribe, or manage the subscription). The API records the request,
 * a job prepares the page with Glimr's key; this waits for its address, then goes there.
 * Add-ons change the subscription without a page: it resolves once they are changed.
 * Resolves with an error code when it could not.
 */
export async function goToBilling(
  workspaceId: string,
  input:
    | { kind: 'checkout'; plan: Plan; interval: BillingInterval; return_path: string }
    | { kind: 'portal'; return_path: string }
    | { kind: 'addons'; addons: Record<AddonKey, number>; return_path: string },
): Promise<string | null> {
  try {
    const { id } = await api.requestBilling(workspaceId, input)
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, attempt < 5 ? 600 : 1500))
      const request = await api.billingRequest(workspaceId, id)
      if (request.status === 'ready') {
        // Add-ons change on the subscription itself: no Stripe page to open.
        if (request.url) window.location.assign(request.url)
        return null
      }
      if (request.status === 'failed') return request.error ?? 'provider_error'
    }
    return 'timeout'
  } catch (err) {
    return err instanceof ApiError ? err.message : 'unexpected'
  }
}

/**
 * Admin: opens the Checkout page a customer would get for this Stripe price, to see that it
 * works (amount, period, tax). Never paid: Stripe sends the admin back to `returnPath`.
 */
export async function goToPriceCheck(price: string, returnPath: string): Promise<string | null> {
  try {
    const { id } = await api.adminPriceCheck(price, returnPath)
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, attempt < 5 ? 600 : 1500))
      const check = await api.adminPriceCheckStatus(id)
      if (check.status === 'ready' && check.url) {
        window.location.assign(check.url)
        return null
      }
      if (check.status === 'failed') return check.error ?? 'provider_error'
    }
    return 'timeout'
  } catch (err) {
    return err instanceof ApiError ? err.message : 'unexpected'
  }
}
