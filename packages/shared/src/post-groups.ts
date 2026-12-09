import { DRAFT_CHANNELS, POST_LIMITS, postLength, type DraftChannel } from './drafting'
import { bodyLimit, postSignature, SIGNATURE_CHANNELS, type DraftTarget } from './diffusion'
import type { Lang } from './langs'
import { networkPostRule, type TopicConfig } from './topic-config'

/**
 * Networks that share one text: close length settings (Bluesky and W, both on the AT
 * Protocol, by default). The AI writes the text once per language and each
 * network gets a copy, instead of rewriting it for every network.
 */
export interface PostGroup {
  /** Name of the group in the AI output: its networks, joined by "_" (`bluesky_w`). */
  key: string
  channels: DraftChannel[]
  /** Every language one of its networks publishes in. */
  langs: Lang[]
  /** Each network with its own languages: a copy goes only where it is published. */
  targets: DraftTarget[]
}

/**
 * Two networks share a text when the room their settings leave for it (signature
 * deducted) is within this margin: 5 % of the smaller one, 10 characters at least.
 */
export const SHARED_TEXT_MARGIN = { ratio: 0.05, min: 10 }

const margin = (max: number) =>
  Math.max(SHARED_TEXT_MARGIN.min, Math.round(max * SHARED_TEXT_MARGIN.ratio))

/** Room the settings of a network leave for the text: its maximum, signature deducted. */
export function settingMax(config: TopicConfig, channel: DraftChannel): number {
  return bodyLimit(
    channel,
    '',
    networkPostRule(config, channel).max_chars,
    longestSignature(config, channel),
  )
}

/**
 * The posts to write, grouped by close length settings: networks whose maximum (signature
 * deducted) is within SHARED_TEXT_MARGIN share one text, whatever their other settings.
 * The shared text follows the strictest values of its group (groupRule).
 */
export function postGroups(config: TopicConfig, targets: readonly DraftTarget[]): PostGroup[] {
  const order = (c: DraftChannel) => DRAFT_CHANNELS.indexOf(c)
  const sorted = targets
    .filter((t) => t.langs.length)
    .map((t) => ({ target: t, max: settingMax(config, t.channel) }))
    .sort((a, b) => a.max - b.max || order(a.target.channel) - order(b.target.channel))
  const clusters: DraftTarget[][] = []
  let floor = -Infinity
  for (const { target, max } of sorted) {
    const last = clusters.at(-1)
    if (last && max - floor <= margin(floor)) last.push(target)
    else {
      clusters.push([target])
      floor = max
    }
  }
  return clusters
    .map((members) => members.sort((a, b) => order(a.channel) - order(b.channel)))
    .sort((a, b) => order(a[0]!.channel) - order(b[0]!.channel))
    .map((members) => {
      const langs = new Set(members.flatMap((m) => m.langs))
      return {
        key: members.map((m) => m.channel).join('_'),
        channels: members.map((m) => m.channel),
        langs: config.output_langs.filter((lang) => langs.has(lang)),
        targets: members.map((m) => ({ channel: m.channel, langs: [...m.langs] })),
      }
    })
}

/**
 * Settings of a shared text: the strictest of its networks (the smallest maximum, signature
 * deducted, and the fewest hashtags; the largest minimum, never above the maximum).
 */
export function groupRule(
  config: TopicConfig,
  channels: readonly DraftChannel[],
): { min_chars: number | null; max_chars: number; max_hashtags: number } {
  const rules = channels.map((c) => networkPostRule(config, c))
  const max = Math.min(...channels.map((c) => settingMax(config, c)))
  const mins = rules.flatMap((r) => (r.min_chars === null ? [] : [r.min_chars]))
  return {
    min_chars: mins.length ? Math.min(Math.max(...mins), max) : null,
    max_chars: max,
    max_hashtags: Math.min(...rules.map((r) => r.max_hashtags)),
  }
}

/** Groups of every network, for the settings (which ones share a text). */
export function channelGroups(config: TopicConfig, channels: readonly DraftChannel[]) {
  return postGroups(
    config,
    channels.map((channel) => ({ channel, langs: [...config.output_langs] })),
  ).map((g) => g.channels)
}

/** Longest signature of a network over the languages of the topic (so that all fit). */
export function longestSignature(config: TopicConfig, channel: DraftChannel = 'linkedin'): string {
  return config.output_langs
    .map((lang) => postSignature(config, channel, lang))
    .reduce((longest, s) => (postLength(s) > postLength(longest) ? s : longest), '')
}

/** Longest signature of each network that has one (the room drafting leaves for it). */
export function longestSignatures(config: TopicConfig): Partial<Record<DraftChannel, string>> {
  return Object.fromEntries(SIGNATURE_CHANNELS.map((c) => [c, longestSignature(config, c)]))
}

/**
 * Room for the shared text of a group: what every one of its networks takes once the link
 * and its signature are added. `limits`: a network's own limit (a Mastodon instance).
 */
export function groupBodyLimit(
  channels: readonly DraftChannel[],
  url: string,
  signatures: Partial<Record<DraftChannel, string>> = {},
  limits: Partial<Record<DraftChannel, number>> = {},
): number {
  return Math.min(
    ...channels.map((channel) =>
      bodyLimit(channel, url, limits[channel] ?? POST_LIMITS[channel], signatures[channel] ?? ''),
    ),
  )
}

/**
 * The length and hashtag settings, one line per group of networks sharing a text (its
 * strictest values), as the AI prompts read them. Settings of the person, given to the
 * model like their written rules. The signature added after a post counts in its length.
 */
export function networkRulesForPrompt(
  config: TopicConfig,
  channels: readonly DraftChannel[],
): string {
  const ordered = DRAFT_CHANNELS.filter((c) => channels.includes(c))
  return postGroups(
    config,
    ordered.map((channel) => ({ channel, langs: [...config.output_langs] })),
  )
    .map((group) => {
      const { min_chars: min, max_chars: max, max_hashtags } = groupRule(config, group.channels)
      const length = min === null ? `up to ${max} characters` : `${min} to ${max} characters`
      const hashtags = max_hashtags === 0 ? 'no hashtags' : `at most ${max_hashtags} hashtags`
      const shared =
        group.channels.length > 1 ? ` (one text, published on ${group.channels.join(' and ')})` : ''
      return `- ${group.key}${shared}: ${length}, ${hashtags}`
    })
    .join('\n')
}
