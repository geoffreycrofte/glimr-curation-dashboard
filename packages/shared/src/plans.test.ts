import { describe, expect, it } from 'vitest'
import { addonBelowUsage, addonQuantities, PLAN_FEATURES } from './plans'
import { collectCooldownLeft } from './topic-config'

const catalog = [
  { key: 'extra_topic' as const, topics: 1, members: 0 },
  { key: 'extra_member' as const, topics: 0, members: 1 },
]
const plan = {
  max_topics: 6,
  max_members: 3,
  topics: 5,
  members: 2,
  pending_invitations: 1,
  addons: { extra_topic: 2, extra_member: 1 },
}

describe('add-ons', () => {
  it('reads quantities, missing or odd values at 0', () => {
    expect(addonQuantities({ extra_topic: 2, extra_member: -1 })).toEqual({
      extra_topic: 2,
      extra_member: 0,
    })
    expect(addonQuantities(null)).toEqual({ extra_topic: 0, extra_member: 0 })
  })

  it('refuses fewer units than what the workspace uses', () => {
    expect(addonBelowUsage(plan, catalog, { extra_topic: 1, extra_member: 1 })).toBeNull()
    expect(addonBelowUsage(plan, catalog, { extra_topic: 0, extra_member: 1 })).toBe('extra_topic')
    // A pending invitation holds a seat.
    expect(addonBelowUsage(plan, catalog, { extra_topic: 2, extra_member: 0 })).toBe('extra_member')
  })
})

describe('offers', () => {
  it('keeps the newsletter and Conversations from Essential up, MCP for Pro', () => {
    expect(PLAN_FEATURES.own_keys).toMatchObject({ newsletter: false, conversations: false })
    expect(PLAN_FEATURES.essential).toMatchObject({ newsletter: true, mcp: false })
    expect(PLAN_FEATURES.pro.mcp).toBe(true)
  })
})

describe('collect now', () => {
  it('waits longer after a web search than after a feed', () => {
    const now = Date.parse('2026-12-13T10:00:00Z')
    const at = '2026-12-13T09:55:00Z'
    expect(collectCooldownLeft({ type: 'exa', run_requested_at: at }, now)).toBe(10)
    expect(collectCooldownLeft({ type: 'rss', run_requested_at: at }, now)).toBe(0)
    expect(collectCooldownLeft({ type: 'exa', run_requested_at: null }, now)).toBe(0)
  })
})
