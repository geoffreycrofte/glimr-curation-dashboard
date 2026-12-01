/**
 * Image generation with OpenAI (gpt-image-2, medium quality), with the workspace's own key.
 * Checked 2026-12-01 on developers.openai.com: POST /v1/images/edits takes JSON with
 * `images` [{image_url: data URL}] for a reference, /v1/images/generations without one;
 * `size` WIDTHxHEIGHT (multiples of 16), `quality`, `output_format` jpeg; the image comes
 * back in data[0].b64_json with a `usage` object (input_tokens_details.image_tokens and
 * text_tokens, output_tokens). 401: bad key; 429 credit_balance_exhausted: no credit left.
 */
import {
  errorCode,
  OPENAI_IMAGE_MODEL,
  OPENAI_IMAGE_PRICING,
  type ImageAspect,
} from '@glimr/shared'
import { USER_AGENT } from '../lib/fetch-text'
import { fromBase64, toBase64, type ImageBilling, type ImageGenerator } from './gemini'

export const OPENAI_API = 'https://api.openai.com/v1'

/** About 1 megapixel in each shape (both sides multiples of 16). */
export const OPENAI_SIZES: Record<ImageAspect, string> = {
  '1:1': '1024x1024',
  '4:5': '1024x1280',
  '9:16': '864x1536',
  '16:9': '1536x864',
  '3:2': '1536x1024',
}

interface OpenAIUsage {
  input_tokens?: number
  output_tokens?: number
  input_tokens_details?: { image_tokens?: number; text_tokens?: number }
}

export function openaiBilling(usage: OpenAIUsage | undefined): ImageBilling {
  const image = usage?.input_tokens_details?.image_tokens ?? 0
  const text =
    usage?.input_tokens_details?.text_tokens ?? Math.max(0, (usage?.input_tokens ?? 0) - image)
  const output = usage?.output_tokens ?? 0
  const p = OPENAI_IMAGE_PRICING
  return {
    provider: 'openai',
    model: OPENAI_IMAGE_MODEL,
    units: { input_text_tokens: text, input_image_tokens: image, output_tokens: output },
    cost_usd: (text * p.textInput + image * p.imageInput + output * p.imageOutput) / 1_000_000,
  }
}

export const openaiImage: ImageGenerator = async (request) => {
  const common = {
    model: OPENAI_IMAGE_MODEL,
    prompt: request.prompt,
    size: OPENAI_SIZES[request.aspect],
    quality: 'medium',
    output_format: 'jpeg',
    n: 1,
  }
  const [path, body] = request.reference
    ? [
        'images/edits',
        {
          ...common,
          images: [
            {
              image_url: `data:${request.reference.mime};base64,${toBase64(request.reference.bytes)}`,
            },
          ],
        },
      ]
    : ['images/generations', common]
  let res: Response
  try {
    res = await fetch(`${OPENAI_API}/${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${request.apiKey}`,
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180_000),
    })
  } catch {
    return { ok: false, error: errorCode('provider_error', 'openai') }
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    console.log(JSON.stringify({ openai_error: res.status, body: text.slice(0, 600) }))
    if (res.status === 401) return { ok: false, error: errorCode('invalid_credential', 'openai') }
    if (res.status === 429)
      return {
        ok: false,
        error: /credit_balance_exhausted|insufficient_quota|spend_limit/.test(text)
          ? errorCode('credits_exhausted', 'openai')
          : errorCode('rate_limited', 'openai'),
      }
    if (res.status === 400 && /moderation|safety/i.test(text))
      return { ok: false, error: 'image_blocked' }
    return { ok: false, error: errorCode('provider_error', 'openai') }
  }
  const answer = (await res.json().catch(() => null)) as {
    data?: { b64_json?: string }[]
    usage?: OpenAIUsage
  } | null
  const billing = openaiBilling(answer?.usage)
  const data = answer?.data?.[0]?.b64_json
  if (!data) return { ok: false, error: errorCode('provider_response', 'openai'), billing }
  return { ok: true, bytes: fromBase64(data), mime: 'image/jpeg', billing }
}
