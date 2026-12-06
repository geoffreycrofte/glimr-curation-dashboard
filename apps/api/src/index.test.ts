import { afterEach, describe, expect, it, vi } from 'vitest'
import worker from './index'

afterEach(() => vi.unstubAllGlobals())

function env(slug: string | null) {
  const assets: string[] = []
  vi.stubGlobal('fetch', async (input: Request | string, init?: RequestInit) => {
    const request = new Request(input, init)
    const fn = new URL(request.url).pathname.split('/').pop()
    const answer =
      fn === 'page_slug_for_host'
        ? slug
        : fn === 'newsletter_page'
          ? {
              name_fr: 'Veille',
              name_en: 'Watch',
              plan: 'pro',
              has_key: false,
              config: {
                output_langs: ['fr'],
                newsletter: { lists: { fr: 1 } },
                page: { enabled: true },
              },
              issues: [],
            }
          : null
    return new Response(JSON.stringify(answer), { headers: { 'Content-Type': 'application/json' } })
  })
  return {
    assets,
    env: {
      SUPABASE_URL: 'http://127.0.0.1:54321',
      SUPABASE_PUBLISHABLE_KEY: 'x',
      ASSETS: {
        fetch: async (request: Request) => (
          assets.push(new URL(request.url).pathname),
          new Response('board')
        ),
      },
    } as never,
  }
}
const ctx = { waitUntil() {}, passThroughOnException() {} } as never

describe('worker routing', () => {
  it('serves the board from the assets on Glimr hosts', async () => {
    const { env: e, assets } = env(null)
    const res = await worker.fetch(new Request('https://glimr.cc/t/x/settings'), e, ctx)
    expect(await res.text()).toBe('board')
    expect(assets).toEqual(['/t/x/settings'])
  })

  it('serves the newsletter page at the root of a custom domain, never the board', async () => {
    const { env: e, assets } = env('veille')
    const res = await worker.fetch(new Request('https://news.example.com/fr'), e, ctx)
    expect(res.status).toBe(200)
    const html = await res.text()
    expect(html).toContain('<h1>Veille</h1>')
    // Links stay on the person's domain, and Pro has no Glimr line.
    expect(html).toContain('href="https://news.example.com/fr"')
    expect(html).not.toContain('Glimr.cc')
    expect(assets).toEqual([])
  })

  it('answers 404 on an unknown or inactive custom domain', async () => {
    const { env: e, assets } = env(null)
    const res = await worker.fetch(new Request('https://other.example.com/'), e, ctx)
    expect(res.status).toBe(404)
    expect(assets).toEqual([])
  })
})
