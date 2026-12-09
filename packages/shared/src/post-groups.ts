import { DRAFT_CHANNELS, POST_LIMITS, postLength, type DraftChannel } from './drafting'
import { bodyLimit, postSignature, type DraftTarget } from './diffusion'
import type { Lang } from './langs'
import { networkPostRule, type TopicConfig } from './topic-config'

/**
 * Networks that share one text: the same length and hashtag settings (Bluesky and W, both
 * on the AT Protocol, by default). The AI writes the text once per language and each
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

const ruleKey = (config: TopicConfig, channel: DraftChannel) => {
  const rule = networkPostRule(config, channel)
  return `${rule.min_chars ?? ''}|${rule.max_chars}|${rule.max_hashtags}`
}

/** The posts to write, grouped by identical length and hashtag settings. */
export function postGroups(config: TopicConfig, targets: readonly DraftTarget[]): PostGroup[] {
  const groups = new Map<string, DraftTarget[]>()
  for (const target of targets) {
    if (!target.langs.length) continue
    const key = ruleKey(config, target.channel)
    groups.set(key, [...(groups.get(key) ?? []), target])
  }
  return [...groups.values()].map((members) => {
    const langs = new Set(members.flatMap((m) => m.langs))
    return {
      key: members.map((m) => m.channel).join('_'),
      channels: members.map((m) => m.channel),
      langs: config.output_langs.filter((lang) => langs.has(lang)),
      targets: members.map((m) => ({ channel: m.channel, langs: [...m.langs] })),
    }
  })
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
 * The length and hashtag settings, one line per group of networks sharing a text, as the
 * AI prompts read them. Settings of the person, given to the model like their written
 * rules. The signature added after a post counts in its length setting.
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
      const rule = networkPostRule(config, group.channels[0]!)
      // Room the longest signature of the group takes from the setting.
      const max = Math.min(
        ...group.channels.map((c) => bodyLimit(c, '', rule.max_chars, longestSignature(config, c))),
      )
      const min = rule.min_chars === null ? null : Math.min(rule.min_chars, max)
      const length = min === null ? `up to ${max} characters` : `${min} to ${max} characters`
      const hashtags =
        rule.max_hashtags === 0 ? 'no hashtags' : `at most ${rule.max_hashtags} hashtags`
      const shared =
        group.channels.length > 1 ? ` (one text, published on ${group.channels.join(' and ')})` : ''
      return `- ${group.key}${shared}: ${length}, ${hashtags}`
    })
    .join('\n')
}
