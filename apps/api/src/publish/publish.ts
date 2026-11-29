import {
  accountFor,
  composePost,
  emphasisToHtml,
  firstCommentFor,
  networkPostRule,
  postSignature,
  errorCode,
  type DraftChannel,
  type Lang,
  type TopicConfig,
} from '@glimr/shared'
import type { BlueskyAccount, DiscordWebhook, TelegramChannel } from './direct'
import type { MastodonAccount, PublishImage, PublishRequest, PublishResult } from './networks'

/** LinkedIn, bold trial on: **phrases** go out as <strong>. Elsewhere, the text as is. */
export function withEmphasis(config: TopicConfig, channel: DraftChannel, content: string): string {
  return channel === 'linkedin' && networkPostRule(config, channel).emphasis
    ? emphasisToHtml(content)
    : content
}

/** An image of a composed post, its text alternative in every language. */
export interface DueImage {
  path: string
  /** Signed address, valid for an hour. */
  url: string
  mime: string
  width: number
  height: number
  alt: Record<string, string>
}

export interface DuePost {
  id: string
  /** The post comes from an item of the news watch, or from a composition (Création). */
  item_id: string | null
  composition_id: string | null
  topic_id: string
  workspace_id: string
  channel: DraftChannel
  lang: Lang | null
  body: string
  /** null: default of the topic; '': none (LinkedIn only). */
  first_comment: string | null
  publish_attempts: number
  /** Link appended after the text: the item's page, the composition's link, or none. */
  link: string
  images: DueImage[]
  topic_config: TopicConfig
}

/**
 * Keys of a workspace. The networks published directly can have several accounts, keyed
 * by their account name (handle, user@instance, webhook id).
 */
export interface PublishCredentials {
  zernio?: string
  /**
   * Platform mode: `zernio` is Glimr's key, which reaches every workspace's profile; only
   * the accounts of this workspace's own profile may be published to.
   */
  zernioAccounts?: string[]
  mastodon: Record<string, MastodonAccount>
  bluesky: Record<string, BlueskyAccount>
  w: Record<string, BlueskyAccount>
  discord: Record<string, DiscordWebhook>
  telegram: Record<string, TelegramChannel>
}

/**
 * The account a topic chose for a network published directly. A topic set when the
 * workspace had a single account (or an older id) still finds it while there is one.
 */
/** The account name under which a direct network's key is stored. */
function credentialAccount(keys: PublishCredentials, service: PublishService, found: unknown) {
  if (service === 'zernio') return undefined
  const accounts = keys[service] as Record<string, unknown>
  return Object.keys(accounts).find((name) => accounts[name] === found)
}

export function pickAccount<T>(accounts: Record<string, T>, accountId: string): T | undefined {
  const found = accounts[accountId]
  if (found) return found
  const all = Object.values(accounts)
  return all.length === 1 ? all[0] : undefined
}

/** Who publishes a channel: Zernio for the networks with app review, the others directly. */
export type PublishService = 'zernio' | 'mastodon' | 'bluesky' | 'w' | 'discord' | 'telegram'

export interface PublishStore {
  /** Takes the due posts; another run will not take them for 10 minutes. */
  claimDue(limit: number): Promise<DuePost[]>
  credentials(workspaceId: string): Promise<PublishCredentials>
  markSent(post: DuePost, result: { external_id: string | null; url: string | null }): Promise<void>
  /** final: the post fails for good (status failed); else it is scheduled again at `retryAt`. */
  markFailed(post: DuePost, error: string, final: boolean, retryAt?: Date): Promise<void>
  /** Leaves the post scheduled, to be taken again after `retryAt` (rate limits). */
  release(post: DuePost, retryAt: Date): Promise<void>
  markCredentialInvalid(
    workspaceId: string,
    provider: PublishService,
    account?: string,
  ): Promise<void>
  /** An item whose posts have all left the queue, with at least one sent, is published. */
  finishItem(topicId: string, itemId: string): Promise<void>
  /** Same for a composition. */
  finishComposition(compositionId: string): Promise<void>
  /** Bytes of an image, for the networks it is uploaded to. */
  imageBytes(path: string): Promise<Uint8Array>
}

export interface Networks {
  zernio(apiKey: string, accountId: string, request: PublishRequest): Promise<PublishResult>
  mastodon(account: MastodonAccount, request: PublishRequest): Promise<PublishResult>
  bluesky(
    account: BlueskyAccount,
    request: PublishRequest & { url: string },
  ): Promise<PublishResult>
  w(account: BlueskyAccount, request: PublishRequest & { url: string }): Promise<PublishResult>
  discord(webhook: DiscordWebhook, request: PublishRequest): Promise<PublishResult>
  telegram(channel: TelegramChannel, request: PublishRequest): Promise<PublishResult>
}

export const MAX_PUBLISH_ATTEMPTS = 3
export const MAX_POSTS_PER_RUN = 20
const RETRY_DELAY_MINUTES = 15

export interface PublishReport {
  sent: number
  failed: number
  retried: number
}

const provider = (channel: DraftChannel): PublishService =>
  channel === 'mastodon' ||
  channel === 'bluesky' ||
  channel === 'w' ||
  channel === 'discord' ||
  channel === 'telegram'
    ? channel
    : 'zernio'

/**
 * Publishes the posts whose slot has come. One post per channel and language, sent
 * to the account the topic settings give for that pair.
 */
export async function publish(deps: {
  store: PublishStore
  networks: Networks
  now?: () => Date
  limit?: number
}): Promise<PublishReport> {
  const now = deps.now ?? (() => new Date())
  const report: PublishReport = { sent: 0, failed: 0, retried: 0 }
  const posts = await deps.store.claimDue(deps.limit ?? MAX_POSTS_PER_RUN)
  const credentials = new Map<string, PublishCredentials>()
  /** workspace/provider pairs to leave alone for this run (bad key, rate limit). */
  const blocked = new Set<string>()
  const items = new Set<string>()
  const compositions = new Set<string>()
  const later = (attempt: number) =>
    new Date(now().getTime() + RETRY_DELAY_MINUTES * attempt * 60_000)

  for (const post of posts) {
    if (post.item_id) items.add(`${post.topic_id}/${post.item_id}`)
    if (post.composition_id) compositions.add(post.composition_id)
    const service = provider(post.channel)
    const account = post.lang ? accountFor(post.topic_config, post.channel, post.lang) : undefined
    if (!post.lang || !account) {
      await deps.store.markFailed(
        post,
        errorCode('channel_not_configured', `${post.channel}/${post.lang ?? ''}`),
        true,
      )
      report.failed++
      continue
    }
    // Zernio is one key; a direct network can have several accounts, blocked one by one.
    const blockKey = `${post.workspace_id}/${service}/${service === 'zernio' ? '' : account.account_id}`
    if (blocked.has(blockKey)) {
      await deps.store.release(post, later(1))
      report.retried++
      continue
    }

    if (!credentials.has(post.workspace_id))
      credentials.set(post.workspace_id, await deps.store.credentials(post.workspace_id))
    const keys = credentials.get(post.workspace_id)!

    const request: PublishRequest = {
      channel: post.channel,
      lang: post.lang,
      content: withEmphasis(
        post.topic_config,
        post.channel,
        composePost(
          post.body,
          post.link,
          postSignature(post.topic_config, post.channel, post.lang),
        ),
      ),
      firstComment: firstCommentFor(post.topic_config, post.channel, post.lang, post.first_comment),
      idempotencyKey: `glimr-${post.id}-${post.publish_attempts}`,
      ...(post.images.length
        ? {
            images: post.images.map((image): PublishImage => ({
              url: image.url,
              mime: image.mime,
              width: image.width,
              height: image.height,
              alt: image.alt[post.lang!] ?? '',
              load: () => deps.store.imageBytes(image.path),
            })),
          }
        : {}),
    }
    const mastodon = pickAccount(keys.mastodon, account.account_id)
    const bluesky = pickAccount(keys.bluesky, account.account_id)
    const w = pickAccount(keys.w, account.account_id)
    const discord = pickAccount(keys.discord, account.account_id)
    const telegram = pickAccount(keys.telegram, account.account_id)
    const found =
      service === 'zernio'
        ? keys.zernio
        : service === 'mastodon'
          ? mastodon
          : service === 'bluesky'
            ? bluesky
            : service === 'w'
              ? w
              : service === 'discord'
                ? discord
                : telegram
    if (
      service === 'zernio' &&
      keys.zernioAccounts &&
      !keys.zernioAccounts.includes(account.account_id)
    ) {
      await deps.store.markFailed(
        post,
        errorCode('channel_not_configured', `${post.channel}/${post.lang}`),
        true,
      )
      report.failed++
      continue
    }
    if (!found) {
      await deps.store.markFailed(post, errorCode('missing_credential', service), true)
      report.failed++
      continue
    }
    const result: PublishResult =
      service === 'zernio'
        ? await deps.networks.zernio(keys.zernio!, account.account_id, request)
        : service === 'mastodon'
          ? await deps.networks.mastodon(mastodon!, request)
          : service === 'bluesky'
            ? await deps.networks.bluesky(bluesky!, { ...request, url: post.link })
            : service === 'w'
              ? await deps.networks.w(w!, { ...request, url: post.link })
              : service === 'discord'
                ? await deps.networks.discord(discord!, request)
                : await deps.networks.telegram(telegram!, request)

    if (result.ok) {
      await deps.store.markSent(post, result)
      report.sent++
      continue
    }
    if (result.invalidCredential) {
      await deps.store.markCredentialInvalid(
        post.workspace_id,
        service,
        service === 'zernio' ? undefined : credentialAccount(keys, service, found),
      )
      blocked.add(blockKey)
    }
    if (result.error.startsWith('rate_limited')) {
      blocked.add(blockKey)
      await deps.store.release(post, later(1))
      report.retried++
      continue
    }
    const attempt = post.publish_attempts + 1
    const final = !result.retry || attempt >= MAX_PUBLISH_ATTEMPTS
    await deps.store.markFailed(post, result.error, final, final ? undefined : later(attempt))
    if (final) report.failed++
    else report.retried++
  }

  for (const key of items) {
    const [topicId, itemId] = key.split('/') as [string, string]
    await deps.store.finishItem(topicId, itemId)
  }
  for (const id of compositions) await deps.store.finishComposition(id)
  return report
}
