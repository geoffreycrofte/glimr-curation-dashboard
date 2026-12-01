/**
 * Image generation with FLUX.1 Kontext [pro] (Black Forest Labs), with the workspace's own
 * key. Checked 2026-12-01 on docs.bfl.ai: POST https://api.bfl.ai/v1/flux-kontext-pro with
 * the `x-key` header and {prompt, input_image (base64), aspect_ratio, output_format}; the
 * answer gives a `polling_url` and a `cost` in credits ($0.01 each); polling returns a
 * status ("Ready", "Pending", "Request Moderated", "Content Moderated", "Error") and, once
 * ready, `result.sample`, a URL that expires after 10 minutes (downloaded at once).
 */
import { BFL_USD_PER_CREDIT, errorCode, FLUX_IMAGE_MODEL } from '@glimr/shared'
import { USER_AGENT } from '../lib/fetch-text'
import { toBase64, type ImageBilling, type ImageGenerator } from './gemini'

export const BFL_API = 'https://api.bfl.ai/v1'
const POLL_MS = 1500
const MAX_POLLS = 80

type Sleep = (ms: number) => Promise<void>
const sleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Only BFL's own hosts: the polling and delivery URLs come from its answer. */
function isBflUrl(value: unknown): value is string {
  try {
    const url = new URL(String(value))
    return (
      url.protocol === 'https:' && (url.hostname === 'bfl.ai' || url.hostname.endsWith('.bfl.ai'))
    )
  } catch {
    return false
  }
}

function failure(status: number): string {
  if (status === 401 || status === 403) return errorCode('invalid_credential', 'bfl')
  if (status === 402) return errorCode('credits_exhausted', 'bfl')
  if (status === 429) return errorCode('rate_limited', 'bfl')
  return errorCode('provider_error', 'bfl')
}

export function fluxImage(wait: Sleep = sleep): ImageGenerator {
  return async (request) => {
    const headers = { 'x-key': request.apiKey, 'User-Agent': USER_AGENT }
    let res: Response
    try {
      res = await fetch(`${BFL_API}/${FLUX_IMAGE_MODEL}`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          prompt: request.prompt,
          ...(request.reference ? { input_image: toBase64(request.reference.bytes) } : {}),
          aspect_ratio: request.aspect,
          output_format: 'jpeg',
        }),
        signal: AbortSignal.timeout(30_000),
      })
    } catch {
      return { ok: false, error: errorCode('provider_error', 'bfl') }
    }
    if (!res.ok) {
      console.log(
        JSON.stringify({
          bfl_error: res.status,
          body: (await res.text().catch(() => '')).slice(0, 600),
        }),
      )
      return { ok: false, error: failure(res.status) }
    }
    const created = (await res.json().catch(() => null)) as {
      polling_url?: string
      cost?: number | null
    } | null
    if (!created || !isBflUrl(created.polling_url))
      return { ok: false, error: errorCode('provider_response', 'bfl') }
    const credits = Number(created.cost ?? 0)
    const billing: ImageBilling = {
      provider: 'bfl',
      model: FLUX_IMAGE_MODEL,
      units: { credits },
      cost_usd: credits * BFL_USD_PER_CREDIT,
    }

    for (let i = 0; i < MAX_POLLS; i++) {
      await wait(POLL_MS)
      let poll: Response
      try {
        poll = await fetch(created.polling_url, {
          headers: { ...headers, accept: 'application/json' },
          signal: AbortSignal.timeout(15_000),
        })
      } catch {
        continue
      }
      if (!poll.ok) return { ok: false, error: failure(poll.status), billing }
      const body = (await poll.json().catch(() => null)) as {
        status?: string
        result?: { sample?: string } | null
      } | null
      const status = body?.status ?? ''
      if (status === 'Pending' || status === '') continue
      if (status === 'Request Moderated' || status === 'Content Moderated')
        return { ok: false, error: 'image_blocked', billing }
      if (status !== 'Ready' || !isBflUrl(body?.result?.sample))
        return { ok: false, error: errorCode('provider_error', 'bfl'), billing }
      const image = await fetch(body.result.sample, { signal: AbortSignal.timeout(30_000) }).catch(
        () => null,
      )
      if (!image?.ok) return { ok: false, error: errorCode('provider_error', 'bfl'), billing }
      const bytes = new Uint8Array(await image.arrayBuffer())
      return { ok: true, bytes, mime: 'image/jpeg', billing }
    }
    return { ok: false, error: 'timeout', billing }
  }
}
