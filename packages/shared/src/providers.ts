import type { SourceType } from './domain'

/** External services whose keys are set per workspace, from the board. */
export const PROVIDERS = [
  'anthropic',
  'exa',
  'google',
  'bfl',
  'openai',
  'github',
  'zernio',
  'mastodon',
  'bluesky',
  'w',
  'discord',
  'telegram',
  'brevo',
  'sendfox',
] as const
export type Provider = (typeof PROVIDERS)[number]

export const CREDENTIAL_STATUSES = ['unchecked', 'ok', 'invalid'] as const
export type CredentialStatus = (typeof CREDENTIAL_STATUSES)[number]

export interface WorkspaceCredential {
  workspace_id: string
  provider: Provider
  /**
   * Which account of the service: the handle (Bluesky), user@instance (Mastodon), the
   * webhook id (Discord), the channel id (Telegram). Empty for the other services, which have one key per workspace.
   */
  account: string
  hint: string
  status: CredentialStatus
  status_detail: string | null
  checked_at: string | null
  updated_at: string
  /** Not secret: Zernio accounts, Mastodon instance and account. */
  meta: CredentialMeta
}

/**
 * Access asked by the "Connect with Zernio" button (docs.zernio.com/oauth/scopes, checked
 * 2026-12-12): publish (POST /v2/posts), read a post again for its link, list the accounts.
 */
export const ZERNIO_OAUTH_SCOPES = 'posts:read posts:write accounts:read'

/**
 * Glimr channels published through Zernio, with Zernio's name for each platform: the
 * networks whose API needs an approved app. Bluesky, W, Mastodon, Discord and Telegram are direct.
 */
export const ZERNIO_PLATFORMS = {
  linkedin: 'linkedin',
  facebook: 'facebook',
} as const
export type ZernioChannel = keyof typeof ZERNIO_PLATFORMS

/** Social accounts reachable through Zernio (only the channels Glimr publishes to). */
export interface ZernioAccount {
  id: string
  /** The Glimr channel of the account. */
  platform: ZernioChannel
  username: string
  active: boolean
}

export interface CredentialMeta {
  /** zernio: connected with the "Connect with Zernio" button (OAuth tokens, no API key). */
  oauth?: boolean
  /** zernio_oauth (Glimr's key): the client id, public, used to start an authorization. */
  client_id?: string
  /** brevo: active email templates, to pick the confirmation (double opt-in) one. */
  templates?: { id: number; name: string }[]
  /** zernio: accounts listed when the key was checked or refreshed. */
  accounts?: ZernioAccount[]
  /** mastodon: instance base URL (https://mastodon.social). */
  instance?: string
  /** mastodon: account handle (user@instance). */
  acct?: string
  /** mastodon: maximum length of a post on this instance. */
  max_characters?: number
  /** bluesky, w: the account (handle, DID) and the server that hosts it (PDS). */
  handle?: string
  did?: string
  pds?: string
  /** discord: the webhook and the channel it posts to. */
  webhook_name?: string
  guild_id?: string
  channel_id?: string
  /** telegram: the channel the bot posts to (its id, title, public name) and the bot. */
  chat_id?: string
  chat_title?: string
  chat_username?: string
  bot_username?: string
  /** brevo, sendfox: contact lists (and Brevo senders), to choose them in the topic settings. */
  lists?: NewsletterList[]
  senders?: BrevoSender[]
  refreshed_at?: string
}

/** Networks published directly, where a workspace can connect several accounts. */
/**
 * Keys of Glimr itself, set in the admin space: the AI of the onboarding and of the offers
 * where Glimr provides the AI, Zernio in platform mode (highest offer), and Resend for the
 * service emails (access requests). Other AI services join this list when Glimr supports
 * them.
 */
export const PLATFORM_PROVIDERS = [
  'anthropic',
  'exa',
  'google',
  'zernio',
  /** Glimr's OAuth client at Zernio ("Connect with Zernio"): "client_id:client_secret". */
  'zernio_oauth',
  'resend',
  'stripe',
  'stripe_webhook',
  'cloudflare',
] as const
export type PlatformProvider = (typeof PLATFORM_PROVIDERS)[number]

export const MULTI_ACCOUNT_PROVIDERS = ['mastodon', 'bluesky', 'w', 'discord', 'telegram'] as const
export type MultiAccountProvider = (typeof MULTI_ACCOUNT_PROVIDERS)[number]

export function isMultiAccount(provider: Provider): provider is MultiAccountProvider {
  return (MULTI_ACCOUNT_PROVIDERS as readonly string[]).includes(provider)
}

/** Services that send the newsletter. */
export const NEWSLETTER_PROVIDERS = ['brevo', 'sendfox'] as const
export type NewsletterProvider = (typeof NEWSLETTER_PROVIDERS)[number]

export interface NewsletterList {
  id: number
  name: string
  subscribers: number | null
}
export type BrevoList = NewsletterList

export interface BrevoSender {
  id: number
  name: string
  email: string
  active: boolean
}

export interface ProviderInfo {
  /**
   * required: nothing works without it; source: needed by the sources of that type;
   * optional: improves things; diffusion: needed to publish on social networks;
   * newsletter: needed to send the newsletter.
   */
  need: 'required' | 'source' | 'optional' | 'diffusion' | 'newsletter'
  /** Source type that needs this key, if any. */
  sourceType?: SourceType
  /** Where the key is created (checked 2026-10-01). Help text is in the board translations. */
  url: string
}

export const PROVIDER_INFO: Record<Provider, ProviderInfo> = {
  anthropic: { need: 'required', url: 'https://platform.claude.com/docs/en/get-api-key' },
  exa: { need: 'source', sourceType: 'exa', url: 'https://dashboard.exa.ai/api-keys' },
  // Checked 2026-11-29: Gemini API keys, created in Google AI Studio.
  google: { need: 'optional', url: 'https://aistudio.google.com/docs/api-key' },
  // Checked 2026-12-01: Black Forest Labs dashboard (API, Keys) and OpenAI's API keys page.
  bfl: { need: 'optional', url: 'https://dashboard.bfl.ai' },
  openai: { need: 'optional', url: 'https://platform.openai.com/settings/organization/api-keys' },
  github: {
    need: 'optional',
    sourceType: 'github',
    url: 'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens',
  },
  // Checked 2026-10-02 (docs.zernio.com, docs.joinmastodon.org).
  zernio: { need: 'diffusion', url: 'https://zernio.com/dashboard/api-keys' },
  mastodon: { need: 'diffusion', url: 'https://docs.joinmastodon.org/client/token/' },
  // Checked 2026-11-12: Bluesky app passwords, Discord channel webhooks.
  bluesky: { need: 'diffusion', url: 'https://bsky.app/settings/app-passwords' },
  // Checked 2026-11-25: W's help centre (the app password is created in W's settings).
  w: { need: 'diffusion', url: 'https://wsocial.support' },
  discord: {
    need: 'diffusion',
    url: 'https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks',
  },
  // Checked 2026-11-25: BotFather creates the bot and gives its token.
  telegram: { need: 'diffusion', url: 'https://core.telegram.org/bots/features#botfather' },
  // Checked 2026-10-02 (help.brevo.com).
  brevo: {
    need: 'newsletter',
    url: 'https://help.brevo.com/hc/en-us/articles/209467485-Create-and-manage-your-API-keys',
  },
  // Checked 2026-11-11 (sendfox.com/developer/docs): personal access tokens.
  sendfox: { need: 'newsletter', url: 'https://sendfox.com/account/oauth' },
}

/** Provider whose key a source type needs to run (GitHub works without, but is rate limited). */
export function requiredProvider(type: SourceType): Provider | null {
  return type === 'exa' ? 'exa' : null
}

/**
 * Machine-readable errors stored in sources.last_error and returned by the API
 * (`error` field), translated by the board. Format: "code" or "code:detail".
 */
export const ERROR_CODES = [
  'missing_credential', // :provider
  'invalid_credential', // :provider
  'rate_limited', // :provider
  'provider_response', // :provider (unexpected answer)
  'http', // :status
  'timeout',
  'unreachable',
  'private_address',
  'unsupported_protocol',
  'not_a_feed',
  'no_feed',
  'declared_feed_invalid',
  'invalid_config',
  'insufficient_content',
  'budget_exceeded',
  'token_quota_reached', // plans where Glimr provides the AI: the month's tokens are used up
  'search_quota_reached', // plans where Glimr provides the search: the month's searches are used up
  'collect_cooldown', // :minutes left (collect now was asked for this source a moment ago)
  'plan_feature', // :feature (newsletter, conversations, mcp: not in the workspace's offer)
  'addons_unavailable', // the offer sells no add-ons, or the workspace has no subscription
  'addon_below_usage', // :addon (fewer units than what the workspace uses)
  'addon_max_quantity', // :addon (more units than one workspace may buy)
  'plan_topic_limit', // the plan allows no more topics
  'plan_account_limit', // the plan allows no more LinkedIn or Facebook accounts through Glimr
  'billing_inactive', // trial over or subscription stopped: pay to go on
  'billing_not_configured', // Stripe keys or prices not set in the admin space
  'subscribed', // the offer of a paying workspace changes through Stripe
  'stripe_refused', // :stripe error code (Stripe refused to open the payment page)
  'refusal',
  'invalid_output',
  'provider_error',
  'account_disconnected', // :channel (reconnect the account in Zernio)
  'post_rejected', // :channel (content refused by the network)
  'post_too_long', // :channel/lang
  'channel_not_configured', // :channel/lang (no account set in the topic settings)
  'no_slot', // no daily slot (posts per day at 0)
  'slot_taken',
  'nothing_to_schedule',
  'newsletter_not_configured', // :lang (no list or no sender)
  'credits_exhausted', // :provider
  'empty_digest', // nothing validated since the last newsletter
  'email_sender_missing', // no sender set for the service emails (admin space)
  'no_platform_admin', // nobody to notify
  'onboarding_unavailable', // no Glimr key for the onboarding assistant
  'onboarding_credit_exhausted', // onboarding credit or Glimr's monthly cap reached
  'alt_missing', // :lang (an image of a composed post has no text alternative in it)
  'too_many_images', // a composed post takes at most 4 images
  'image_quota_reached', // the plan's images of the month are used up
  'image_blocked', // the image model refused the request (its safety rules)
  'image_too_large', // the generated image is over the 2 MB the networks take
  'image_running', // an image is already being generated for this post
  'page_slug_taken', // another newsletter page already has this address
  'page_slug_invalid', // not lowercase words joined by hyphens, too short, or reserved
  'doi_template_missing', // Brevo: no confirmation template chosen for the page sign-ups
  'plan_custom_domain', // custom domains come with the Pro offer
  'domain_invalid', // not a subdomain such as news.example.com, or one of Glimr's names
  'domain_taken', // another page already uses this domain
  'domain_unavailable', // Glimr's Cloudflare key is not set yet (admin space)
  'domain_failed', // Cloudflare could not validate the domain or issue its certificate
  'zernio_oauth_unavailable', // Glimr's OAuth client at Zernio is not set yet (admin space)
  'zernio_oauth_denied', // the person refused the access on Zernio's consent screen
  'zernio_oauth_expired', // the authorization ended (revoked, or not used for 30 days)
  'unexpected',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

export function errorCode(code: ErrorCode, detail?: string | number): string {
  return detail === undefined ? code : `${code}:${detail}`
}

export function parseErrorCode(value: string): { code: ErrorCode; detail?: string } | null {
  const [code, ...rest] = value.split(':')
  if (!(ERROR_CODES as readonly string[]).includes(code ?? '')) return null
  return { code: code as ErrorCode, detail: rest.length ? rest.join(':') : undefined }
}
