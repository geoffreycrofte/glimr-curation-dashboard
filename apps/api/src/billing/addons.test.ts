import { describe, expect, it } from 'vitest'
import { addonItems, addonsOfSubscription, type AddonPrices } from './addons'

const prices: AddonPrices[] = [
  { key: 'extra_topic', stripe_price_month: 'price_tm', stripe_price_year: 'price_ty' },
  { key: 'extra_member', stripe_price_month: 'price_mm', stripe_price_year: null },
]
const sub = (data: { id: string; price: string; quantity: number }[]) => ({
  items: { data: data.map((d) => ({ id: d.id, price: { id: d.price }, quantity: d.quantity })) },
})

describe('add-ons on a subscription', () => {
  it('reads the units from the items, the offer apart', () => {
    const s = sub([
      { id: 'si_plan', price: 'price_pro', quantity: 1 },
      { id: 'si_t', price: 'price_ty', quantity: 3 },
    ])
    expect(addonsOfSubscription(s, prices)).toEqual({ extra_topic: 3, extra_member: 0 })
  })

  it('adds, changes and removes items', () => {
    const s = sub([
      { id: 'si_plan', price: 'price_pro', quantity: 1 },
      { id: 'si_t', price: 'price_tm', quantity: 2 },
    ])
    expect(addonItems(s, prices, 'month', { extra_topic: 4, extra_member: 1 })).toEqual([
      { id: 'si_t', quantity: 4 },
      { price: 'price_mm', quantity: 1 },
    ])
    expect(addonItems(s, prices, 'month', { extra_topic: 0, extra_member: 0 })).toEqual([
      { id: 'si_t', deleted: true },
    ])
    expect(addonItems(s, prices, 'month', { extra_topic: 2, extra_member: 0 })).toEqual([])
  })

  it('refuses an add-on whose price for the period is not set', () => {
    expect(addonItems(sub([]), prices, 'year', { extra_topic: 0, extra_member: 1 })).toBeNull()
  })
})
