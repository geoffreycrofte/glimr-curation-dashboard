import type { Lang } from './langs'
import {
  DEFAULT_DRAFT_CHANNELS,
  DRAFT_CHANNELS,
  POST_LIMITS,
  postLength,
  type DraftChannel,
} from './drafting'
import type { TopicConfig } from './topic-config'

/** The link to the source goes after the text of the post, separated by a blank line. */
export const LINK_SEPARATOR = '\n\n'

/** Mastodon counts every link as 23 characters, whatever its length. */
const MASTODON_URL_LENGTH = 23

/** Text, link (none for a composed post without a link), signature: the published post. */
export function composePost(body: string, url: string, signature = ''): string {
  const tail = signature.trim()
  return [body.trim(), url.trim(), tail].filter(Boolean).join(LINK_SEPARATOR)
}

/** Room taken by a signature at the end of the post (blank line included). */
function signatureLength(signature: string): number {
  const tail = signature.trim()
  return tail ? LINK_SEPARATOR.length + postLength(tail) : 0
}

/** Room taken by the link (blank line included); none without a link. */
function linkLength(channel: DraftChannel, url: string): number {
  if (!url.trim()) return 0
  return LINK_SEPARATOR.length + (channel === 'mastodon' ? MASTODON_URL_LENGTH : postLength(url))
}

/** Length of the published post (text, link, signature), as the network counts it. */
export function publishedLength(
  channel: DraftChannel,
  body: string,
  url: string,
  signature = '',
): number {
  return postLength(body.trim()) + linkLength(channel, url) + signatureLength(signature)
}

/** Room left for the text once the link (and the signature, if any) is added. */
export function bodyLimit(
  channel: DraftChannel,
  url: string,
  limit: number = POST_LIMITS[channel],
  signature = '',
): number {
  return limit - linkLength(channel, url) - signatureLength(signature)
}

/** Networks whose posts can end with a signature, set per topic and language. */
export const SIGNATURE_CHANNELS = [
  'linkedin',
  'facebook',
] as const satisfies readonly DraftChannel[]

/** Text added at the end of every post of this channel and language (LinkedIn, Facebook). */
export function postSignature(config: TopicConfig, channel: DraftChannel, lang: Lang): string {
  if (channel === 'linkedin') return config.linkedin.signature[lang] ?? ''
  // A config read without parsing (an older topic) may not have the field yet.
  if (channel === 'facebook') return config.facebook?.signature[lang] ?? ''
  return ''
}

/**
 * What follows the link of a post: the topic's mention of an AI-generated image (when the
 * post carries one and the topic set a mention in that language), then the LinkedIn or Facebook
 * signature. Counted in the length of the post like the signature.
 */
export function postTail(
  config: TopicConfig,
  channel: DraftChannel,
  lang: Lang,
  generatedImage: boolean,
): string {
  // A config read without parsing (an older topic) may not have the image settings yet.
  const label = generatedImage ? (config.image?.ai_label[lang] ?? '').trim() : ''
  return [label, postSignature(config, channel, lang).trim()].filter(Boolean).join('\n\n')
}

/**
 * First comment of a post: its own choice (`''` turns it off), else the default of the
 * topic. LinkedIn only; `null` when there is none to publish.
 */
export function firstCommentFor(
  config: TopicConfig,
  channel: DraftChannel,
  lang: Lang,
  own: string | null,
): string | null {
  if (channel !== 'linkedin') return null
  const text = (own ?? config.linkedin.first_comment[lang] ?? '').trim()
  return text || null
}

export type ChannelAccount = TopicConfig['channels'][number]

/** Account that publishes this channel in this language, if the topic has one. */
export function accountFor(
  config: TopicConfig,
  channel: DraftChannel,
  lang: Lang,
): ChannelAccount | undefined {
  return config.channels.find((c) => c.channel === channel && c.langs.includes(lang))
}

/** Length limits of the posts of a workspace: a Mastodon instance can allow more. */
export function postLimits(mastodonMax?: number | null): Record<DraftChannel, number> {
  return { ...POST_LIMITS, mastodon: mastodonMax ?? POST_LIMITS.mastodon }
}

/** A post that can go on the queue: an account publishes it and it fits its network. */
export function canSchedule(
  config: TopicConfig,
  post: { channel: DraftChannel; lang: Lang | null; body: string },
  url: string,
  limits: Record<DraftChannel, number>,
): boolean {
  return (
    !!post.lang &&
    !!accountFor(config, post.channel, post.lang) &&
    fitsLimit(config, post, url, limits)
  )
}

/** The published post (text, link, signature) fits the limit of its network. */
export function fitsLimit(
  config: TopicConfig,
  post: { channel: DraftChannel; lang: Lang | null; body: string },
  url: string,
  limits: Record<DraftChannel, number>,
): boolean {
  const signature = post.lang ? postSignature(config, post.channel, post.lang) : ''
  return publishedLength(post.channel, post.body, url, signature) <= limits[post.channel]
}

/** Channels with at least one account, for the scheduling of an item. */
export function configuredChannels(config: TopicConfig): DraftChannel[] {
  return [...new Set(config.channels.map((c) => c.channel))]
}

/**
 * Posts a drafted item lacks: a channel and language the drafting writes today (the
 * networks of the topic, with or without an account, in their languages) with no post yet,
 * typically a network or a language added after the item was drafted.
 */
export function missingPosts(
  config: TopicConfig,
  posts: readonly { channel: DraftChannel; lang: Lang | null }[],
): { channel: DraftChannel; lang: Lang }[] {
  const have = new Set(posts.map((p) => `${p.channel}/${p.lang}`))
  return draftTargets(config).flatMap((target) =>
    target.langs
      .filter((lang) => !have.has(`${target.channel}/${lang}`))
      .map((lang) => ({ channel: target.channel, lang })),
  )
}

/**
 * Channels drafted for an item of this topic: the default ones, those it publishes to, and
 * those it said it aims at (onboarding) before connecting an account.
 */
export function draftChannels(config: TopicConfig): DraftChannel[] {
  const used = new Set<DraftChannel>([
    ...DEFAULT_DRAFT_CHANNELS,
    ...configuredChannels(config),
    ...config.target_channels,
  ])
  return DRAFT_CHANNELS.filter((c) => used.has(c))
}

/** A channel and the languages its posts are written in. */
export interface DraftTarget {
  channel: DraftChannel
  langs: Lang[]
}

/**
 * Languages a channel is written in: those its accounts publish in, when it has accounts;
 * every language of the topic otherwise (a channel drafted before any account is chosen).
 */
export function channelLangs(config: TopicConfig, channel: DraftChannel): Lang[] {
  const accounts = config.channels.filter((c) => c.channel === channel)
  if (!accounts.length) return [...config.output_langs]
  const published = new Set(accounts.flatMap((a) => a.langs))
  return config.output_langs.filter((lang) => published.has(lang))
}

/**
 * Posts drafted for an item: each channel of draftChannels with its languages. A language
 * no account of the channel publishes in is not written (no tokens spent on it).
 */
export function draftTargets(config: TopicConfig): DraftTarget[] {
  return draftChannels(config)
    .map((channel) => ({ channel, langs: channelLangs(config, channel) }))
    .filter((target) => target.langs.length > 0)
}

// ---------------------------------------------------------------------------
// Slots
// ---------------------------------------------------------------------------

/** Publication times actually used each day: sorted, at most `posts_per_day`. */
export function dailySlots(schedule: TopicConfig['schedule']): string[] {
  return [...new Set(schedule.slots)].sort().slice(0, schedule.posts_per_day)
}

const pad = (n: number) => String(n).padStart(2, '0')

function zonedParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date)
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  }
}

/** Offset of the time zone at this instant, in milliseconds (UTC+2 gives 7 200 000). */
function offsetMs(date: Date, timeZone: string): number {
  const p = zonedParts(date, timeZone)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return asUtc - Math.floor(date.getTime() / 1000) * 1000
}

/** Calendar day (YYYY-MM-DD) of an instant in a time zone. */
export function zonedDay(date: Date, timeZone: string): string {
  const p = zonedParts(date, timeZone)
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`
}

/** Instant of a wall-clock time (day YYYY-MM-DD, time HH:MM) in a time zone. */
export function zonedTimeToUtc(day: string, time: string, timeZone: string): Date {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  const [hh, mm] = time.split(':').map(Number) as [number, number]
  const wall = Date.UTC(y, m - 1, d, hh, mm)
  // Two passes: the offset can change between the guess and the result (DST).
  const first = wall - offsetMs(new Date(wall), timeZone)
  return new Date(wall - offsetMs(new Date(first), timeZone))
}

export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  const date = new Date(Date.UTC(y, m - 1, d + days))
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
}

/** Monday (YYYY-MM-DD) of the week of a calendar day: weeks start on Monday. */
export function startOfWeek(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  return addDays(day, -((weekday + 6) % 7))
}

/** A slot closer than this is skipped: it leaves time to read the posts once more. */
export const MIN_LEAD_MINUTES = 5

/**
 * Next slot of the topic that no item uses yet, or null when the queue is paused
 * (no daily slot) or full over the horizon.
 */
/** Day of the week (0 Sunday to 6 Saturday) of a calendar day (YYYY-MM-DD). */
export function weekdayOf(day: string): number {
  return new Date(`${day}T12:00:00Z`).getUTCDay()
}

/** The schedule publishes on this calendar day (YYYY-MM-DD). */
export function isPublicationDay(schedule: TopicConfig['schedule'], day: string): boolean {
  // A schedule read without parsing (an older topic) may not have the field yet.
  return schedule.weekdays?.includes(weekdayOf(day)) ?? true
}

export function nextFreeSlot(
  schedule: TopicConfig['schedule'],
  taken: readonly (string | Date)[],
  now = new Date(),
  horizonDays = 90,
): Date | null {
  const times = dailySlots(schedule)
  if (!times.length) return null
  const busy = new Set(taken.map((t) => new Date(t).getTime()))
  const earliest = now.getTime() + MIN_LEAD_MINUTES * 60 * 1000
  const today = zonedDay(now, schedule.timezone)
  for (let i = 0; i <= horizonDays; i++) {
    const day = addDays(today, i)
    if (!isPublicationDay(schedule, day)) continue
    for (const time of times) {
      const slot = zonedTimeToUtc(day, time, schedule.timezone)
      if (slot.getTime() >= earliest && !busy.has(slot.getTime())) return slot
    }
  }
  return null
}
