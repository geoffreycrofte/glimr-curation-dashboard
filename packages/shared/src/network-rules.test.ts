import { describe, expect, it } from 'vitest'
import { NETWORK_POST_DEFAULTS } from './drafting'
import {
  channelGroups,
  groupBodyLimit,
  groupRule,
  longestSignatures,
  networkRulesForPrompt,
  postGroups,
} from './post-groups'
import { postSignature } from './diffusion'
import { networkPostRule, parseTopicConfig } from './topic-config'

describe('network post rules', () => {
  it('gives every network its default when the topic changed nothing', () => {
    const config = parseTopicConfig({})
    expect(networkPostRule(config, 'facebook')).toEqual(NETWORK_POST_DEFAULTS.facebook)
  })

  it('keeps a topic setting, within what the network takes', () => {
    const config = parseTopicConfig({
      ai: { network_rules: { bluesky: { min_chars: 400, max_chars: 900, max_hashtags: 1 } } },
    })
    expect(networkPostRule(config, 'bluesky')).toEqual({
      min_chars: 300,
      max_chars: 300,
      max_hashtags: 1,
    })
  })

  it('reads an older config without the field', () => {
    const config = parseTopicConfig({})
    const old = { ...config, ai: { ...config.ai, network_rules: undefined } }
    // @ts-expect-error an older stored config, read without parsing
    expect(networkPostRule(old, 'linkedin')).toEqual(NETWORK_POST_DEFAULTS.linkedin)
  })

  it('says the rules as the prompts read them, one line per shared text', () => {
    const config = parseTopicConfig({})
    expect(networkRulesForPrompt(config, ['discord', 'linkedin', 'w', 'bluesky', 'facebook'])).toBe(
      [
        '- linkedin_facebook (one text, published on linkedin and facebook): 600 to 1000 characters, at most 3 hashtags',
        '- bluesky_w (one text, published on bluesky and w): up to 280 characters, at most 2 hashtags',
        '- discord: 200 to 800 characters, no hashtags',
      ].join('\n'),
    )
  })

  it('counts the signature in the length setting', () => {
    const config = parseTopicConfig({ linkedin: { signature: { fr: 'x'.repeat(98) } } })
    expect(networkRulesForPrompt(config, ['linkedin'])).toBe(
      '- linkedin: 600 to 900 characters, at most 3 hashtags',
    )
  })

  it('ignores the shelved bold trial of older configs', () => {
    const old = { min_chars: null, max_chars: 1300, max_hashtags: 3, emphasis: true }
    const config = parseTopicConfig({ ai: { network_rules: { linkedin: old } } })
    expect(networkPostRule(config, 'linkedin')).toEqual({
      min_chars: null,
      max_chars: 1300,
      max_hashtags: 3,
    })
    expect(networkRulesForPrompt(config, ['linkedin'])).toBe(
      '- linkedin: up to 1300 characters, at most 3 hashtags',
    )
  })
})

describe('post groups', () => {
  it('writes one text for the networks with the same settings, each in its languages', () => {
    const config = parseTopicConfig({ output_langs: ['fr', 'en'] })
    const groups = postGroups(config, [
      { channel: 'linkedin', langs: ['fr', 'en'] },
      { channel: 'bluesky', langs: ['en'] },
      { channel: 'w', langs: ['fr'] },
      { channel: 'mastodon', langs: ['fr'] },
    ])
    expect(groups.map((g) => [g.key, g.langs])).toEqual([
      ['linkedin', ['fr', 'en']],
      ['bluesky_w', ['fr', 'en']],
      ['mastodon', ['fr']],
    ])
    expect(groups[1]!.targets).toEqual([
      { channel: 'bluesky', langs: ['en'] },
      { channel: 'w', langs: ['fr'] },
    ])
  })

  it('shares a text between close lengths, with the strictest settings', () => {
    const at = (max: number, max_hashtags = 2) => ({
      min_chars: null,
      max_chars: max,
      max_hashtags,
    })
    const config = parseTopicConfig({
      ai: {
        network_rules: {
          linkedin: at(200, 3),
          facebook: at(205),
          bluesky: at(200),
          mastodon: at(195, 0),
          discord: at(260),
        },
      },
    })
    expect(
      channelGroups(config, ['linkedin', 'bluesky', 'mastodon', 'facebook', 'discord']),
    ).toEqual([['linkedin', 'bluesky', 'mastodon', 'facebook'], ['discord']])
    expect(groupRule(config, ['linkedin', 'bluesky', 'mastodon', 'facebook'])).toEqual({
      min_chars: null,
      max_chars: 195,
      max_hashtags: 0,
    })
  })

  it('deducts the signature before comparing lengths', () => {
    const config = parseTopicConfig({ linkedin: { signature: { fr: 'x'.repeat(98) } } })
    expect(channelGroups(config, ['linkedin', 'facebook'])).toEqual([['linkedin'], ['facebook']])
  })

  it('splits a group when a network gets its own settings', () => {
    const config = parseTopicConfig({
      ai: { network_rules: { w: { min_chars: null, max_chars: 250, max_hashtags: 2 } } },
    })
    expect(channelGroups(config, ['bluesky', 'w'])).toEqual([['bluesky'], ['w']])
  })

  it('gives the shared text the room every network of the group has', () => {
    const url = 'https://example.org/a'
    // Bluesky: 300 - 2 - 21; Mastodon: 500 - 2 - 23.
    expect(groupBodyLimit(['bluesky', 'mastodon'], url)).toBe(277)
    expect(groupBodyLimit(['linkedin', 'facebook'], url, { linkedin: 'sig' })).toBe(3000 - 23 - 5)
  })

  it('counts the Facebook signature like the LinkedIn one', () => {
    const config = parseTopicConfig({
      linkedin: { signature: { fr: 'x'.repeat(98) } },
      facebook: { signature: { fr: 'y'.repeat(98) } },
    })
    expect(postSignature(config, 'facebook', 'fr')).toBe('y'.repeat(98))
    expect(channelGroups(config, ['linkedin', 'facebook'])).toEqual([['linkedin', 'facebook']])
    expect(longestSignatures(config)).toEqual({
      linkedin: 'x'.repeat(98),
      facebook: 'y'.repeat(98),
    })
    expect(groupBodyLimit(['facebook'], '', longestSignatures(config))).toBe(3000 - 100)
  })
})
