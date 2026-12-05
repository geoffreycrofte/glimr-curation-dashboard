import { afterEach, describe, expect, it, vi } from 'vitest'
import { pages } from './pages'

const sent: unknown[] = []
const env = {
  SUPABASE_URL: 'http://127.0.0.1:54321',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_x',
  JOBS: { send: async (m: unknown) => void sent.push(m) },
} as never

const ISSUE = '6f1c0a9e-0000-4000-8000-000000000001'
const page = (overrides: Record<string, unknown> = {}) => ({
  name_fr: 'Accessibilité',
  name_en: 'Accessibility',
  plan: 'essential',
  has_key: true,
  config: {
    output_langs: ['fr', 'en', 'de'],
    newsletter: {
      provider: 'sendfox',
      lists: { fr: 1, en: 2 },
      title: { fr: 'Veille a11y' },
      logo_url: 'https://e.org/logo.png',
    },
    page: { enabled: true, description: { fr: 'Chaque vendredi.' } },
  },
  issues: [
    { id: ISSUE, lang: 'fr', sent_at: '2026-12-04T07:00:00Z', item_count: 3 },
    { id: 'other', lang: 'en', sent_at: '2026-12-04T07:00:00Z', item_count: 3 },
  ],
  ...overrides,
})

/** Answers each database function from `answers`; records what was asked. */
function database(answers: Record<string, unknown | { error: string }>) {
  const calls: { fn: string; body: Record<string, unknown> }[] = []
  vi.stubGlobal('fetch', async (input: Request | string, init?: RequestInit) => {
    const request = new Request(input, init)
    const fn = new URL(request.url).pathname.split('/').pop()!
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    calls.push({ fn, body })
    const answer = answers[fn]
    if (answer && typeof answer === 'object' && 'error' in answer)
      return new Response(JSON.stringify({ message: answer.error, code: 'P0001' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      })
    return new Response(JSON.stringify(answer ?? null), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  })
  return calls
}

const form = (fields: Record<string, string>) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(fields).toString(),
})

afterEach(() => {
  vi.unstubAllGlobals()
  sent.length = 0
})

describe('newsletter pages', () => {
  it('sends the root to the first language that has a list', async () => {
    database({ newsletter_page: page() })
    const res = await pages.request('https://glimr.cc/n/veille-a11y', {}, env)
    expect(res.status).toBe(302)
    expect(res.headers.get('Location')).toBe('https://glimr.cc/n/veille-a11y/fr')
  })

  it('renders a language page with its own issues and the branding of the offer', async () => {
    const calls = database({ newsletter_page: page() })
    const res = await pages.request('https://glimr.cc/n/veille-a11y/fr', {}, env)
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const html = await res.text()
    expect(calls[0]).toEqual({ fn: 'newsletter_page', body: { p_slug: 'veille-a11y' } })
    expect(html).toContain('<h1>Veille a11y</h1>')
    expect(html).toContain(`/n/veille-a11y/fr/issues/${ISSUE}`)
    expect(html).not.toContain('/issues/other')
    expect(html).toContain('src="https://e.org/logo.png"')
    expect(html).toContain('Glimr.cc')
    // German has no list: no page, no link to it.
    expect(html).not.toContain('hreflang="de"')
  })

  it('hides the form without a key, or for Brevo without a confirmation template', async () => {
    database({ newsletter_page: page({ has_key: false }) })
    let html = await (await pages.request('https://glimr.cc/n/veille-a11y/fr', {}, env)).text()
    expect(html).not.toContain('<form')
    const brevo = page()
    ;(brevo.config.newsletter as Record<string, unknown>).provider = 'brevo'
    database({ newsletter_page: brevo })
    html = await (await pages.request('https://glimr.cc/n/veille-a11y/fr', {}, env)).text()
    expect(html).not.toContain('<form')
  })

  it('answers 404 for an unknown page, a language without list or a bad address', async () => {
    database({ newsletter_page: null })
    expect((await pages.request('https://glimr.cc/n/nothing-here/fr', {}, env)).status).toBe(404)
    database({ newsletter_page: page() })
    expect((await pages.request('https://glimr.cc/n/veille-a11y/de', {}, env)).status).toBe(404)
    expect((await pages.request('https://glimr.cc/n/Bad_Slug/fr', {}, env)).status).toBe(404)
  })

  it('renders an issue of the right language only', async () => {
    database({
      newsletter_page: page(),
      newsletter_page_issue: {
        issue: { id: ISSUE, lang: 'fr', sent_at: '2026-12-04T07:00:00Z', item_count: 1 },
        items: [{ title: 'WCAG', url: 'https://w3.org', summary: 'Résumé', source_lang: 'en' }],
      },
    })
    const res = await pages.request(`https://glimr.cc/n/veille-a11y/fr/issues/${ISSUE}`, {}, env)
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('<a href="https://w3.org" lang="en">WCAG</a>')
    expect(
      (await pages.request(`https://glimr.cc/n/veille-a11y/en/issues/${ISSUE}`, {}, env)).status,
    ).toBe(404)
  })
})

describe('sign-up form', () => {
  const shown = () => String(Date.now() - 10_000)

  it('queues the sign-up and sends the person back to the page', async () => {
    const calls = database({ newsletter_page: page(), request_page_signup: 'signup-1' })
    const res = await pages.request(
      'https://glimr.cc/n/veille-a11y/fr/subscribe',
      form({ email: 'a@b.co', website: '', t: shown() }),
      env,
    )
    expect(res.status).toBe(303)
    expect(res.headers.get('Location')).toBe(
      'https://glimr.cc/n/veille-a11y/fr?signup=subscribed#signup',
    )
    expect(calls[1]).toEqual({
      fn: 'request_page_signup',
      body: { p_slug: 'veille-a11y', p_lang: 'fr', p_email: 'a@b.co' },
    })
    expect(sent).toEqual([
      { type: 'page-signup', signupId: 'signup-1', pageRoot: 'https://glimr.cc/n/veille-a11y' },
    ])
  })

  it('pretends to a robot that filled the trap, and records nothing', async () => {
    const calls = database({ newsletter_page: page() })
    const res = await pages.request(
      'https://glimr.cc/n/veille-a11y/fr/subscribe',
      form({ email: 'a@b.co', website: 'https://spam.example', t: shown() }),
      env,
    )
    expect(res.headers.get('Location')).toContain('signup=subscribed')
    expect(calls.map((c) => c.fn)).toEqual(['newsletter_page'])
    expect(sent).toEqual([])
  })

  it('refuses a form sent faster than a person types', async () => {
    database({ newsletter_page: page() })
    const res = await pages.request(
      'https://glimr.cc/n/veille-a11y/fr/subscribe',
      form({ email: 'a@b.co', t: String(Date.now()) }),
      env,
    )
    expect(res.headers.get('Location')).toContain('signup=error')
    expect(sent).toEqual([])
  })

  it('reports an invalid address and the rate limit', async () => {
    database({ newsletter_page: page(), request_page_signup: { error: 'invalid_email' } })
    let res = await pages.request(
      'https://glimr.cc/n/veille-a11y/fr/subscribe',
      form({ email: 'nope', t: shown() }),
      env,
    )
    expect(res.headers.get('Location')).toContain('signup=invalid')
    database({ newsletter_page: page(), request_page_signup: { error: 'rate_limited' } })
    res = await pages.request(
      'https://glimr.cc/n/veille-a11y/fr/subscribe',
      form({ email: 'a@b.co', t: shown() }),
      env,
    )
    expect(res.headers.get('Location')).toContain('signup=limit')
  })
})
