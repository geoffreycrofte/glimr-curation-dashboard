import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'
import {
  dnsRecords,
  domainStatus,
  runPageDomain,
  type CloudflareHostnames,
  type CustomHostname,
} from './domains'

const pending: CustomHostname = {
  id: 'cf1',
  hostname: 'news.example.com',
  status: 'pending',
  ssl: { status: 'pending_validation' },
  ownership_verification: {
    type: 'txt',
    name: '_cf-custom-hostname.news.example.com',
    value: 'abc',
  },
}

function fakeDb(row: Record<string, unknown> | null) {
  const writes: { op: string; fields?: Record<string, unknown> }[] = []
  const chain = (result: unknown) => {
    const b: Record<string, unknown> = {}
    for (const m of ['eq', 'select', 'in']) b[m] = () => b
    b.maybeSingle = async () => ({ data: result, error: null })
    b.then = (resolve: (v: unknown) => void) => resolve({ error: null })
    return b
  }
  const db = {
    from: () => ({
      select: () => chain(row),
      update: (fields: Record<string, unknown>) => (
        writes.push({ op: 'update', fields }),
        chain(null)
      ),
      delete: () => (writes.push({ op: 'delete' }), chain(null)),
    }),
  }
  return { db: db as unknown as SupabaseClient, writes }
}

function cloudflare(answer: CustomHostname | 'gone' = pending) {
  const calls: string[] = []
  const api: CloudflareHostnames = {
    create: async (h) => (calls.push(`create ${h}`), pending),
    get: async (id) => (calls.push(`get ${id}`), answer),
    remove: async (id) => (calls.push(`remove ${id}`), 'ok'),
  }
  return { api, calls }
}

describe('custom domains', () => {
  it('lists the CNAME to Glimr and the ownership TXT', () => {
    expect(dnsRecords('news.example.com', pending)).toEqual([
      { type: 'CNAME', name: 'news.example.com', value: 'pages.glimr.cc' },
      { type: 'TXT', name: '_cf-custom-hostname.news.example.com', value: 'abc' },
    ])
  })

  it('is active only with the hostname and its certificate active', () => {
    expect(domainStatus(pending)).toBe('pending')
    expect(domainStatus({ ...pending, status: 'active', ssl: { status: 'active' } })).toBe('active')
    expect(domainStatus({ ...pending, ssl: { status: 'validation_timed_out' } })).toBe('failed')
  })

  it('creates the hostname at Cloudflare, then keeps its records', async () => {
    const { db, writes } = fakeDb({
      topic_id: 't',
      hostname: 'news.example.com',
      status: 'pending',
      cloudflare_id: null,
    })
    const cf = cloudflare()
    expect(await runPageDomain(db, 't', 'old', cf.api)).toBe('pending')
    expect(cf.calls).toEqual(['remove old', 'create news.example.com'])
    expect(writes[0]!.fields).toMatchObject({
      cloudflare_id: 'cf1',
      status: 'pending',
      error: null,
    })
  })

  it('removes the hostname, then the row', async () => {
    const { db, writes } = fakeDb({
      topic_id: 't',
      hostname: 'news.example.com',
      status: 'removing',
      cloudflare_id: 'cf1',
    })
    const cf = cloudflare()
    expect(await runPageDomain(db, 't', null, cf.api)).toBe('removed')
    expect(cf.calls).toEqual(['remove cf1'])
    expect(writes).toEqual([{ op: 'delete' }])
  })

  it('says so while Glimr has no Cloudflare key', async () => {
    const { db, writes } = fakeDb({
      topic_id: 't',
      hostname: 'news.example.com',
      status: 'pending',
      cloudflare_id: null,
    })
    expect(await runPageDomain(db, 't', null, null)).toBe('no_key')
    expect(writes[0]!.fields).toMatchObject({ error: 'domain_unavailable' })
  })
})
