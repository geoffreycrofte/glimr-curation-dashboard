import type { SupabaseClient } from '@supabase/supabase-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brevoSignup, runPageSignup, sendfoxSignup, type SignupDeps } from './signup'

afterEach(() => vi.unstubAllGlobals())

function capture(status: number) {
  const calls: Request[] = []
  vi.stubGlobal('fetch', async (input: Request | string, init?: RequestInit) => {
    calls.push(new Request(input, init))
    return new Response(status === 204 ? null : '{}', { status })
  })
  return calls
}

describe('service calls', () => {
  it('asks Brevo for a double opt-in with the chosen template', async () => {
    const calls = capture(201)
    const result = await brevoSignup('key', {
      email: 'a@b.co',
      listId: 12,
      templateId: 7,
      redirectionUrl: 'https://glimr.cc/n/x/fr?signup=confirmed#signup',
    })
    expect(result).toEqual({ ok: true })
    expect(calls[0]!.url).toBe('https://api.brevo.com/v3/contacts/doubleOptinConfirmation')
    expect(calls[0]!.headers.get('api-key')).toBe('key')
    expect(await calls[0]!.json()).toEqual({
      email: 'a@b.co',
      includeListIds: [12],
      templateId: 7,
      redirectionUrl: 'https://glimr.cc/n/x/fr?signup=confirmed#signup',
    })
  })

  it('adds the contact to the SendFox list as a form', async () => {
    const calls = capture(200)
    expect(await sendfoxSignup('tok', { email: 'a@b.co', listId: 3 })).toEqual({ ok: true })
    expect(calls[0]!.url).toBe('https://api.sendfox.com/contacts')
    expect(calls[0]!.headers.get('Authorization')).toBe('Bearer tok')
    expect(await calls[0]!.text()).toBe('email=a%40b.co&lists%5B%5D=3')
  })

  it('tells a rejected key from another refusal', async () => {
    capture(401)
    expect(await sendfoxSignup('tok', { email: 'a@b.co', listId: 3 })).toEqual({
      ok: false,
      error: 'invalid_credential:sendfox',
      invalidCredential: true,
    })
    capture(400)
    expect(await sendfoxSignup('tok', { email: 'a@b.co', listId: 3 })).toEqual({
      ok: false,
      error: 'provider_response:sendfox',
    })
  })
})

/** Just enough of the Supabase client for the job: records updates, answers the claim. */
function fakeDb(row: unknown, keys: { provider: string; secret: string }[]) {
  const updates: Record<string, unknown>[] = []
  const chain = (result: unknown) => {
    const builder: Record<string, unknown> = {}
    for (const m of ['eq', 'select', 'in', 'lt']) builder[m] = () => builder
    builder.maybeSingle = async () => ({ data: result, error: null })
    builder.then = (resolve: (v: unknown) => void) => resolve({ error: null })
    return builder
  }
  const db = {
    from: () => ({
      update: (fields: Record<string, unknown>) => {
        updates.push(fields)
        return chain(updates.length === 1 ? row : null)
      },
    }),
    rpc: async () => ({ data: keys, error: null }),
  }
  return { db: db as unknown as SupabaseClient, updates }
}

const row = (provider: 'brevo' | 'sendfox', page: Record<string, unknown> = {}) => ({
  id: 's1',
  topic_id: 't1',
  lang: 'fr',
  email: 'a@b.co',
  topic: {
    workspace_id: 'w1',
    page_slug: 'veille',
    config: { newsletter: { provider, lists: { fr: 12 } }, page },
  },
})

describe('sign-up job', () => {
  const deps = (): SignupDeps & { calls: unknown[] } => {
    const calls: unknown[] = []
    return {
      calls,
      brevo: async (key, request) => (calls.push({ key, ...request }), { ok: true }),
      sendfox: async (key, request) => (calls.push({ key, ...request }), { ok: true }),
    }
  }

  it('sends the Brevo confirmation back to the page', async () => {
    const { db, updates } = fakeDb(row('brevo', { brevo_doi_template_id: 7 }), [
      { provider: 'brevo', secret: 'bk' },
    ])
    const d = deps()
    expect(await runPageSignup(db, 's1', 'https://glimr.cc/n/veille', d)).toBe('done')
    expect(d.calls).toEqual([
      {
        key: 'bk',
        email: 'a@b.co',
        listId: 12,
        templateId: 7,
        redirectionUrl: 'https://glimr.cc/n/veille/fr?signup=confirmed#signup',
      },
    ])
    expect(updates).toEqual([{ status: 'processing' }, { error: null, status: 'done' }])
  })

  it('fails without the Brevo template, and without the key', async () => {
    let fake = fakeDb(row('brevo'), [{ provider: 'brevo', secret: 'bk' }])
    expect(await runPageSignup(fake.db, 's1', 'https://x', deps())).toBe('doi_template_missing')
    fake = fakeDb(row('sendfox'), [])
    expect(await runPageSignup(fake.db, 's1', 'https://x', deps())).toBe(
      'missing_credential:sendfox',
    )
  })

  it('does nothing for a sign-up already taken', async () => {
    const { db } = fakeDb(null, [])
    expect(await runPageSignup(db, 's1', 'https://x', deps())).toBe('skipped')
  })
})
