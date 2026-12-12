import {
  errorCode,
  ZERNIO_PLATFORMS,
  type DraftChannel,
  type Lang,
  type ZernioAccount,
  type ZernioChannel,
} from '@glimr/shared'
import { USER_AGENT } from '../lib/fetch-text'

/**
 * Zernio API v2 (docs.zernio.com/resources/migrations/migrating-from-v1, checked
 * 2026-12-12): same key as v1, `id` instead of `_id`, cursor lists, one error body
 * (`error.code`), unknown fields refused. v1 stays served until March 7, 2027.
 */
export const ZERNIO_API = 'https://api.zernio.com/v2'

export type PublishResult =
  | { ok: true; external_id: string | null; url: string | null }
  /**
   * retry: a later attempt may work (network down, rate limit, provider error).
   * pending: the network is still publishing; ask again later with the same key.
   */
  | { ok: false; error: string; retry: boolean; invalidCredential?: boolean; pending?: boolean }

/** An image of a composed post (Création), as each network needs it. */
export interface PublishImage {
  /** Signed address, valid for an hour: Zernio fetches the image from it. */
  url: string
  mime: string
  width: number
  height: number
  /** Text alternative, in the language of the post. */
  alt: string
  /** Bytes, for the networks the image is uploaded to (Bluesky, Mastodon, Discord, Telegram). */
  load(): Promise<Uint8Array>
}

export interface PublishRequest {
  channel: DraftChannel
  lang: Lang
  /** Full text: body, blank line, link. */
  content: string
  /** Same key for the retries of one attempt: a lost answer is not published twice. */
  idempotencyKey: string
  /** LinkedIn: comment Zernio publishes right after the post. */
  firstComment?: string | null
  /** Images of a composed post, in order (at most 4). */
  images?: PublishImage[]
}

const failure = (error: string, retry: boolean, invalidCredential = false): PublishResult => ({
  ok: false,
  error,
  retry,
  invalidCredential,
})

/** Zernio is still publishing: the next run asks again with the same key. */
const stillPublishing = (): PublishResult => ({
  ok: false,
  error: errorCode('provider_error', 'zernio'),
  retry: true,
  pending: true,
})

async function send(url: string, init: RequestInit): Promise<Response | null> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) })
  } catch {
    return null
  }
}

interface ZernioPlatformEntry {
  platform?: string
  status?: string
  platformPostUrl?: string | null
  error?: { category?: string | null } | null
}

interface ZernioPost {
  id?: string
  status?: string
  platforms?: ZernioPlatformEntry[]
}

/** v2 error body: `error.code`, and `error.details` for some codes. */
interface ZernioError {
  error?: { code?: string; details?: { existingPostId?: string; existingProfileId?: string } }
}

/** Zernio error categories that a new attempt with the same content cannot fix. */
const ZERNIO_DISCONNECTED = new Set(['auth_expired', 'account_issue'])
const ZERNIO_REJECTED = new Set(['user_content', 'platform_rejected', 'user_abuse'])

export const zernioHeaders = (apiKey: string, extra: Record<string, string> = {}) => ({
  Authorization: `Bearer ${apiKey}`,
  'User-Agent': USER_AGENT,
  ...extra,
})

/** How long one run waits for a publish job, before leaving it to the next run. */
export const ZERNIO_JOB_POLLS = 6
const ZERNIO_JOB_DELAY_MS = 2000

/** Outcome of a post read on its platform entry (201 answer, or after the job). */
function zernioOutcome(
  post: ZernioPost | undefined,
  platform: string,
  channel: DraftChannel,
): PublishResult {
  const entry = post?.platforms?.find((p) => p.platform === platform) ?? post?.platforms?.[0]
  const status = entry?.status ?? post?.status
  if (status === 'failed' || status === 'cancelled') {
    const category = entry?.error?.category ?? ''
    if (ZERNIO_DISCONNECTED.has(category))
      return failure(errorCode('account_disconnected', channel), false)
    if (ZERNIO_REJECTED.has(category)) return failure(errorCode('post_rejected', channel), false)
    return failure(errorCode('provider_error', 'zernio'), true)
  }
  if (status === 'pending' || status === 'processing' || status === 'uploading')
    return stillPublishing()
  return { ok: true, external_id: post?.id ?? null, url: entry?.platformPostUrl ?? null }
}

/**
 * Follows a publish job (GET /v2/jobs/{jobId}) until it ends, then reads the post for its
 * link. Still running after a few seconds: pending, the next run asks again (the same
 * idempotency key answers the same job).
 */
async function followZernioJob(
  apiKey: string,
  jobId: string,
  postId: string | undefined,
  platform: string,
  channel: DraftChannel,
): Promise<PublishResult> {
  let job: { status?: string; result?: { postId?: string } } = {}
  for (let poll = 0; poll < ZERNIO_JOB_POLLS; poll++) {
    if (poll > 0) await sleep(ZERNIO_JOB_DELAY_MS)
    const res = await send(`${ZERNIO_API}/jobs/${encodeURIComponent(jobId)}`, {
      headers: zernioHeaders(apiKey),
    })
    if (res?.status === 401 || res?.status === 403)
      return failure(errorCode('invalid_credential', 'zernio'), false, true)
    if (!res?.ok) continue
    job = (await res.json().catch(() => ({}))) as typeof job
    if (job.status === 'succeeded' || job.status === 'failed') break
  }
  if (job.status !== 'succeeded' && job.status !== 'failed') return stillPublishing()
  const id = job.result?.postId ?? postId
  if (!id)
    return job.status === 'succeeded'
      ? { ok: true, external_id: null, url: null }
      : failure(errorCode('provider_error', 'zernio'), true)
  const res = await send(`${ZERNIO_API}/posts/${encodeURIComponent(id)}`, {
    headers: zernioHeaders(apiKey),
  })
  const post = res?.ok ? ((await res.json().catch(() => ({}))) as ZernioPost) : undefined
  // Published, but the post could not be read again: sent, without its link.
  if (!post) {
    return job.status === 'succeeded'
      ? { ok: true, external_id: id, url: null }
      : failure(errorCode('provider_error', 'zernio'), true)
  }
  return zernioOutcome({ ...post, id: post.id ?? id }, platform, channel)
}

/**
 * LinkedIn and Facebook (a Page), published now through Zernio (POST /v2/posts). A post
 * due now answers 202 with its publish job (`Location: /v2/jobs/job_post_{postId}`), which
 * is followed until it ends. Checked 2026-12-12 on docs.zernio.com (v2 reference).
 */
export async function publishWithZernio(
  apiKey: string,
  accountId: string,
  request: PublishRequest,
): Promise<PublishResult> {
  const platform = ZERNIO_PLATFORMS[request.channel as ZernioChannel]
  if (!platform) return failure(errorCode('post_rejected', request.channel), false)
  // First comment: platformOptions.firstComment (v2 refuses platformSpecificData).
  const entry = request.firstComment
    ? { platform, accountId, platformOptions: { firstComment: request.firstComment } }
    : { platform, accountId }
  const res = await send(`${ZERNIO_API}/posts`, {
    method: 'POST',
    headers: zernioHeaders(apiKey, {
      'Content-Type': 'application/json',
      'Idempotency-Key': request.idempotencyKey,
    }),
    body: JSON.stringify({
      content: request.content,
      platforms: [entry],
      publishNow: true,
      // Images by public address, with their text alternative: mediaItems[].altText,
      // applied on LinkedIn and Facebook.
      ...(request.images?.length
        ? {
            mediaItems: request.images.map((image) => ({
              type: 'image',
              url: image.url,
              ...(image.alt.trim() ? { altText: image.alt.trim() } : {}),
            })),
          }
        : {}),
    }),
  })
  if (!res) return failure(errorCode('provider_error', 'zernio'), true)
  const body = (await res.json().catch(() => ({}))) as ZernioPost & ZernioError

  if (res.status === 401 || res.status === 403)
    return failure(errorCode('invalid_credential', 'zernio'), false, true)
  if (res.status === 429) return failure(errorCode('rate_limited', 'zernio'), true)
  if (res.status === 409) {
    // Same content already on this account in the last 24 hours: ours.
    if (body.error?.code === 'duplicate_content')
      return { ok: true, external_id: body.error.details?.existingPostId ?? null, url: null }
    // The first request with this key still runs: ask again later, with the same key.
    if (body.error?.code === 'idempotency_conflict') return stillPublishing()
    if (body.error?.code === 'account_parked')
      return failure(errorCode('account_disconnected', request.channel), false)
    return failure(errorCode('provider_error', 'zernio'), true)
  }
  if (res.status === 404) return failure(errorCode('account_disconnected', request.channel), false)
  if (res.status === 400 || res.status === 422)
    return failure(errorCode('post_rejected', request.channel), false)
  if (!res.ok) return failure(errorCode('provider_error', 'zernio'), true)

  if (res.status === 202) {
    const location = res.headers.get('Location') ?? ''
    const jobId =
      location.match(/\/jobs\/([^/?#]+)/)?.[1] ?? (body.id ? `job_post_${body.id}` : null)
    if (!jobId) return failure(errorCode('provider_response', 'zernio'), true)
    return followZernioJob(apiKey, jobId, body.id, platform, request.channel)
  }
  return zernioOutcome(body, platform, request.channel)
}

export interface MastodonAccount {
  /** Base URL of the instance, e.g. https://mastodon.social. */
  instance: string
  token: string
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Uploads an image with its text alternative (POST /api/v2/media, `description`). The
 * instance may still be processing it (202): it is ready once GET /api/v1/media/:id
 * answers 200.
 */
async function uploadMastodonImage(
  account: MastodonAccount,
  image: PublishImage,
): Promise<{ id: string } | PublishResult> {
  const form = new FormData()
  form.append('file', new Blob([await image.load()], { type: image.mime }), 'image')
  form.append('description', image.alt)
  const auth = { Authorization: `Bearer ${account.token}`, 'User-Agent': USER_AGENT }
  const res = await send(`${account.instance}/api/v2/media`, {
    method: 'POST',
    headers: auth,
    body: form,
  })
  if (!res) return failure(errorCode('provider_error', 'mastodon'), true)
  if (res.status === 401 || res.status === 403)
    return failure(errorCode('invalid_credential', 'mastodon'), false, true)
  if (res.status === 429) return failure(errorCode('rate_limited', 'mastodon'), true)
  if (res.status === 422) return failure(errorCode('post_rejected', 'mastodon'), false)
  if (!res.ok) return failure(errorCode('provider_error', 'mastodon'), true)
  const media = (await res.json().catch(() => ({}))) as { id?: string }
  if (!media.id) return failure(errorCode('provider_response', 'mastodon'), true)
  if (res.status === 202) {
    for (let attempt = 0; attempt < 10; attempt++) {
      await sleep(1000)
      const check = await send(`${account.instance}/api/v1/media/${media.id}`, { headers: auth })
      if (check?.status === 200) return { id: media.id }
    }
    return failure(errorCode('provider_error', 'mastodon'), true)
  }
  return { id: media.id }
}

/** Mastodon REST API (POST /api/v1/statuses, scope write:statuses; images: write:media). */
export async function publishToMastodon(
  account: MastodonAccount,
  request: PublishRequest,
): Promise<PublishResult> {
  const mediaIds: string[] = []
  for (const image of request.images ?? []) {
    const uploaded = await uploadMastodonImage(account, image)
    if ('ok' in uploaded) return uploaded
    mediaIds.push(uploaded.id)
  }
  const res = await send(`${account.instance}/api/v1/statuses`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${account.token}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': request.idempotencyKey,
      'User-Agent': USER_AGENT,
    },
    body: JSON.stringify({
      status: request.content,
      language: request.lang,
      visibility: 'public',
      ...(mediaIds.length ? { media_ids: mediaIds } : {}),
    }),
  })
  if (!res) return failure(errorCode('provider_error', 'mastodon'), true)
  if (res.status === 401 || res.status === 403)
    return failure(errorCode('invalid_credential', 'mastodon'), false, true)
  if (res.status === 429) return failure(errorCode('rate_limited', 'mastodon'), true)
  if (res.status === 422) return failure(errorCode('post_rejected', 'mastodon'), false)
  if (!res.ok) return failure(errorCode('provider_error', 'mastodon'), true)
  const status = (await res.json().catch(() => ({}))) as { id?: string; url?: string }
  return { ok: true, external_id: status.id ?? null, url: status.url ?? null }
}

// ---------------------------------------------------------------------------
// Account discovery (credential check and refresh)
// ---------------------------------------------------------------------------

export type AccountsResult =
  { ok: true; accounts: ZernioAccount[] } | { ok: false; invalid: boolean }

/** Zernio's platform name to Glimr's channel. */
const CHANNEL_OF = new Map(
  Object.entries(ZERNIO_PLATFORMS).map(([channel, platform]) => [platform, channel]),
) as Map<string, ZernioChannel>

/** Pages of 100 accounts read at most: more than any workspace connects. */
const MAX_ACCOUNT_PAGES = 10

/**
 * Social accounts connected in Zernio, limited to the networks Glimr publishes to
 * (GET /v2/accounts, cursor pages). With `profileId`, only those of that profile
 * (platform mode).
 */
export async function listZernioAccounts(
  apiKey: string,
  profileId?: string,
): Promise<AccountsResult> {
  const accounts: ZernioAccount[] = []
  let cursor: string | null = null
  for (let page = 0; page < MAX_ACCOUNT_PAGES; page++) {
    const query = new URLSearchParams({ limit: '100' })
    if (profileId) query.set('profileId', profileId)
    if (cursor) query.set('cursor', cursor)
    const res = await send(`${ZERNIO_API}/accounts?${query}`, {
      headers: zernioHeaders(apiKey),
    })
    if (!res) return { ok: false, invalid: false }
    if (res.status === 401 || res.status === 403) return { ok: false, invalid: true }
    if (!res.ok) return { ok: false, invalid: false }
    const body = (await res.json().catch(() => ({}))) as {
      data?: {
        id?: string
        platform?: string
        username?: string
        displayName?: string | null
        status?: string
        isActive?: boolean
        isEnabled?: boolean
      }[]
      pagination?: { nextCursor?: string | null; hasMore?: boolean }
    }
    for (const a of body.data ?? []) {
      const channel = a.platform ? CHANNEL_OF.get(a.platform) : undefined
      if (!a.id || !channel) continue
      accounts.push({
        id: a.id,
        platform: channel,
        username: a.username || a.displayName || a.id,
        active:
          a.isActive !== false &&
          a.isEnabled !== false &&
          (a.status === undefined || a.status === 'connected'),
      })
    }
    cursor = body.pagination?.hasMore ? (body.pagination.nextCursor ?? null) : null
    if (!cursor) break
  }
  return { ok: true, accounts }
}

export type MastodonCheck =
  { ok: true; acct: string; max_characters: number | null } | { ok: false; invalid: boolean }

/** Who the token belongs to, and the post length limit of the instance. */
export async function checkMastodon(account: MastodonAccount): Promise<MastodonCheck> {
  const res = await send(`${account.instance}/api/v1/accounts/verify_credentials`, {
    headers: { Authorization: `Bearer ${account.token}`, 'User-Agent': USER_AGENT },
  })
  if (!res) return { ok: false, invalid: false }
  if (res.status === 401 || res.status === 403) return { ok: false, invalid: true }
  if (!res.ok) return { ok: false, invalid: false }
  const me = (await res.json().catch(() => ({}))) as { acct?: string }
  const host = new URL(account.instance).host
  const acct = me.acct ? (me.acct.includes('@') ? me.acct : `${me.acct}@${host}`) : host

  const info = await send(`${account.instance}/api/v2/instance`, {
    headers: { 'User-Agent': USER_AGENT },
  })
  const instance = info?.ok
    ? ((await info.json().catch(() => ({}))) as {
        configuration?: { statuses?: { max_characters?: number } }
      })
    : {}
  const max = instance.configuration?.statuses?.max_characters
  return { ok: true, acct, max_characters: typeof max === 'number' && max > 0 ? max : null }
}
