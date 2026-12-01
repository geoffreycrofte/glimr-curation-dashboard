import { afterEach, describe, expect, it, vi } from 'vitest'
import { fluxImage } from './flux'
import { OPENAI_SIZES, openaiBilling, openaiImage } from './openai'

const jpeg = new Uint8Array([0xff, 0xd8, 0xff])
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const request = { apiKey: 'k', model: 'm', prompt: 'P', aspect: '16:9' as const }

afterEach(() => vi.unstubAllGlobals())

describe('FLUX Kontext pro', () => {
  it('polls until ready, downloads the image and bills its credits', async () => {
    const calls: string[] = []
    const replies = [
      json({ id: '1', polling_url: 'https://api.eu.bfl.ai/v1/get_result?id=1', cost: 4 }),
      json({ status: 'Pending' }),
      json({ status: 'Ready', result: { sample: 'https://delivery.eu.bfl.ai/x.jpg' } }),
      new Response(jpeg),
    ]
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push(url)
      if (url.endsWith('/flux-kontext-pro')) {
        const body = JSON.parse(String(init?.body))
        expect(body).toMatchObject({ prompt: 'P', aspect_ratio: '16:9', output_format: 'jpeg' })
        expect(body.input_image).toBe(btoa('\x01\x02'))
        expect((init?.headers as Record<string, string>)['x-key']).toBe('k')
      }
      return replies.shift()!
    })
    const result = await fluxImage(async () => {})({
      ...request,
      reference: { mime: 'image/png', bytes: new Uint8Array([1, 2]) },
    })
    expect(result).toMatchObject({ ok: true, mime: 'image/jpeg' })
    expect(result.billing?.cost_usd).toBeCloseTo(0.04)
    expect(calls).toHaveLength(4)
  })

  it('says a moderated request was refused, and no credit left as such', async () => {
    const replies = [
      json({ id: '1', polling_url: 'https://api.bfl.ai/v1/get_result?id=1', cost: 4 }),
      json({ status: 'Content Moderated', result: null }),
    ]
    vi.stubGlobal('fetch', async () => replies.shift()!)
    expect(await fluxImage(async () => {})(request)).toMatchObject({ error: 'image_blocked' })
    vi.stubGlobal('fetch', async () => json({ detail: 'no credits' }, 402))
    expect(await fluxImage(async () => {})(request)).toMatchObject({
      error: 'credits_exhausted:bfl',
    })
  })

  it('never follows a polling address outside BFL', async () => {
    vi.stubGlobal('fetch', async () => json({ id: '1', polling_url: 'https://evil.example/x' }))
    expect(await fluxImage(async () => {})(request)).toMatchObject({
      error: 'provider_response:bfl',
    })
  })
})

describe('OpenAI gpt-image-2', () => {
  it('edits from the reference image and bills its tokens', async () => {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://api.openai.com/v1/images/edits')
      const body = JSON.parse(String(init?.body))
      expect(body).toMatchObject({
        model: 'gpt-image-2',
        size: OPENAI_SIZES['16:9'],
        quality: 'medium',
      })
      expect(body.images[0].image_url).toMatch(/^data:image\/png;base64,/)
      return json({
        data: [{ b64_json: btoa('\xff\xd8\xff') }],
        usage: {
          input_tokens: 700,
          output_tokens: 1000,
          input_tokens_details: { image_tokens: 500, text_tokens: 200 },
        },
      })
    })
    const result = await openaiImage({
      ...request,
      reference: { mime: 'image/png', bytes: new Uint8Array([1]) },
    })
    expect(result).toMatchObject({ ok: true })
    // 200 text tokens at $5, 500 image tokens at $8, 1,000 output tokens at $30 per million.
    expect(result.billing?.cost_usd).toBeCloseTo(0.001 + 0.004 + 0.03, 6)
  })

  it('generates without a reference, and tells an empty balance from a rate limit', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      expect(url).toBe('https://api.openai.com/v1/images/generations')
      return json({ error: { code: 'credit_balance_exhausted' } }, 429)
    })
    expect(await openaiImage(request)).toMatchObject({ error: 'credits_exhausted:openai' })
    vi.stubGlobal('fetch', async () => json({ error: { code: 'rate_limit_exceeded' } }, 429))
    expect(await openaiImage(request)).toMatchObject({ error: 'rate_limited:openai' })
    vi.stubGlobal('fetch', async () => json({ error: {} }, 401))
    expect(await openaiImage(request)).toMatchObject({ error: 'invalid_credential:openai' })
  })

  it('bills from the usage even without its details', () => {
    expect(openaiBilling({ input_tokens: 100, output_tokens: 0 }).cost_usd).toBeCloseTo(0.0005, 6)
  })
})
