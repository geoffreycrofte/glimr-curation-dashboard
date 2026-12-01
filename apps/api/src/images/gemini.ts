/**
 * Image generation with Gemini, over Google's Interactions API (raw HTTP, no SDK in the
 * Worker). Request and response checked on 2026-11-29 on aistudio.google.com/docs/
 * image-generation and /api-reference/interactions-api: `input` blocks (text, image),
 * `response_format` {type: image, aspect_ratio, image_size, mime_type} for an image only,
 * the image back in `steps[].content[]` (type image, base64 `data`, `mime_type`).
 */
import { errorCode, geminiImageCostUsd, type ImageAspect } from '@glimr/shared'
import { USER_AGENT } from '../lib/fetch-text'

export const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta'

export interface ImageRequest {
  apiKey: string
  model: string
  prompt: string
  aspect: ImageAspect
  /** An image to draw from (brand, style), sent with the prompt. */
  reference?: { mime: string; bytes: Uint8Array }
}

export interface ImageUsage {
  input_tokens: number
  image_output_tokens: number
  other_output_tokens: number
}

/** What a generation cost, as logged in usage_log (provider, model, units, dollars). */
export interface ImageBilling {
  provider: string
  model: string
  units: Record<string, number>
  cost_usd: number
}

export type ImageResult =
  | { ok: true; bytes: Uint8Array; mime: string; billing: ImageBilling }
  | { ok: false; error: string; billing?: ImageBilling }

export type ImageGenerator = (request: ImageRequest) => Promise<ImageResult>

export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

export function fromBase64(data: string): Uint8Array {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

interface ContentBlock {
  type?: string
  data?: string
  mime_type?: string
}

interface InteractionResponse {
  status?: string
  steps?: { type?: string; content?: ContentBlock[] }[]
  usage?: {
    total_input_tokens?: number
    total_output_tokens?: number
    total_thought_tokens?: number
    output_tokens_by_modality?: { modality?: string; tokens?: number }[]
  }
}

/** Token counts of an answer: the image's own tokens are priced apart from text and thinking. */
export function readUsage(body: InteractionResponse): ImageUsage {
  const usage = body.usage ?? {}
  const image =
    usage.output_tokens_by_modality?.find((m) => m.modality?.toLowerCase() === 'image')?.tokens ?? 0
  const output = usage.total_output_tokens ?? 0
  return {
    input_tokens: usage.total_input_tokens ?? 0,
    image_output_tokens: image,
    other_output_tokens: Math.max(0, output - image) + (usage.total_thought_tokens ?? 0),
  }
}

/** The last image of the model's answer. */
export function readImage(body: InteractionResponse): ContentBlock | null {
  let found: ContentBlock | null = null
  for (const step of body.steps ?? [])
    for (const block of step.content ?? []) if (block.type === 'image' && block.data) found = block
  return found
}

export const geminiImage: ImageGenerator = async (request) => {
  const input: Record<string, string>[] = [{ type: 'text', text: request.prompt }]
  if (request.reference)
    input.push({
      type: 'image',
      mime_type: request.reference.mime,
      data: toBase64(request.reference.bytes),
    })
  let res: Response
  try {
    res = await fetch(`${GEMINI_API}/interactions`, {
      method: 'POST',
      headers: {
        'x-goog-api-key': request.apiKey,
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify({
        model: request.model,
        input,
        // An image only, at 1K (enough for the networks), in JPEG to stay under 2 MB.
        response_format: {
          type: 'image',
          aspect_ratio: request.aspect,
          image_size: '1K',
          mime_type: 'image/jpeg',
        },
        // Nothing kept on Google's side: one request, no follow-up turn.
        store: false,
      }),
      signal: AbortSignal.timeout(120_000),
    })
  } catch {
    return { ok: false, error: errorCode('provider_error', 'google') }
  }
  if (!res.ok) {
    // Google's own words, in the Worker logs (no key in them), to tell a quota of zero
    // (project without billing) from a real rate limit.
    const text = await res.text().catch(() => '')
    console.log(JSON.stringify({ gemini_error: res.status, body: text.slice(0, 600) }))
    if (res.status === 401 || res.status === 403)
      return { ok: false, error: errorCode('invalid_credential', 'google') }
    if (res.status === 429) return { ok: false, error: errorCode('rate_limited', 'google') }
    return { ok: false, error: errorCode('provider_error', 'google') }
  }
  const body = (await res.json().catch(() => null)) as InteractionResponse | null
  if (!body) return { ok: false, error: errorCode('provider_response', 'google') }
  const usage = readUsage(body)
  const billing: ImageBilling = {
    provider: 'google',
    model: request.model,
    units: { ...usage },
    cost_usd: geminiImageCostUsd(request.model, usage),
  }
  const image = readImage(body)
  // A finished answer without an image: the model declined (its safety rules).
  if (!image?.data) return { ok: false, error: 'image_blocked', billing }
  return {
    ok: true,
    bytes: fromBase64(image.data),
    mime: image.mime_type ?? 'image/jpeg',
    billing,
  }
}

/** Width and height of a JPEG or PNG, read from its header; null if neither. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
  // PNG: IHDR right after the 8-byte signature.
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes.length > 24) {
    const view = new DataView(bytes.buffer, bytes.byteOffset)
    return { width: view.getUint32(16), height: view.getUint32(20) }
  }
  // JPEG: walk the segments to a start-of-frame marker (C0 to CF, except C4, C8, CC).
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let i = 2
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) return null
    const marker = bytes[i + 1]!
    const length = (bytes[i + 2]! << 8) | bytes[i + 3]!
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return {
        height: (bytes[i + 5]! << 8) | bytes[i + 6]!,
        width: (bytes[i + 7]! << 8) | bytes[i + 8]!,
      }
    i += 2 + length
  }
  return null
}
