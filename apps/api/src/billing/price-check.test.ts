import { describe, expect, it } from 'vitest'
import { formEncode } from './stripe'
import { priceCheckSession } from './price-check'

describe('price check', () => {
  it('opens a subscription Checkout for the price alone, with no customer', () => {
    const params = priceCheckSession('price_abc', 'https://app.example/admin?tab=plans')
    expect(params).toMatchObject({
      mode: 'subscription',
      line_items: [{ price: 'price_abc', quantity: 1 }],
      automatic_tax: { enabled: true },
      cancel_url: 'https://app.example/admin?tab=plans',
    })
    expect(params).not.toHaveProperty('customer')
    expect(formEncode(params)).toContain('line_items%5B0%5D%5Bprice%5D=price_abc')
  })
})
