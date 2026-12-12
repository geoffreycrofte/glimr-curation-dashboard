import { describe, expect, it } from 'vitest'
import {
  accountFor,
  channelLangs,
  draftTargets,
  bodyLimit,
  canSchedule,
  composePost,
  dailySlots,
  draftChannels,
  firstCommentFor,
  isPublicationDay,
  missingPosts,
  nextFreeSlot,
  postLimits,
  postSignature,
  publishedLength,
  startOfWeek,
  zonedTimeToUtc,
} from './diffusion'
import { parseTopicConfig } from './topic-config'

const schedule = parseTopicConfig({}).schedule // Europe/Luxembourg, 09:00 and 16:00

describe('zonedTimeToUtc', () => {
  it('converts summer and winter times of Luxembourg', () => {
    expect(zonedTimeToUtc('2026-10-02', '09:00', 'Europe/Luxembourg').toISOString()).toBe(
      '2026-10-02T07:00:00.000Z',
    )
    expect(zonedTimeToUtc('2026-12-02', '09:00', 'Europe/Luxembourg').toISOString()).toBe(
      '2026-12-02T08:00:00.000Z',
    )
  })

  it('handles the day of the change to winter time', () => {
    // 25 October 2026: clocks go back at 03:00 (CEST to CET).
    expect(zonedTimeToUtc('2026-10-25', '16:00', 'Europe/Luxembourg').toISOString()).toBe(
      '2026-10-25T15:00:00.000Z',
    )
  })
})

describe('startOfWeek', () => {
  it('goes back to the Monday, across months and years', () => {
    expect(startOfWeek('2026-11-10')).toBe('2026-11-09') // Tuesday
    expect(startOfWeek('2026-11-09')).toBe('2026-11-09') // Monday
    expect(startOfWeek('2026-11-15')).toBe('2026-11-09') // Sunday
    expect(startOfWeek('2027-01-01')).toBe('2026-12-28') // Friday
  })
})

describe('nextFreeSlot', () => {
  it('takes the next slot of the day', () => {
    const now = new Date('2026-10-02T06:00:00Z') // 08:00 in Luxembourg
    expect(nextFreeSlot(schedule, [], now)?.toISOString()).toBe('2026-10-02T07:00:00.000Z')
  })

  it('skips taken slots and goes to the next days', () => {
    const now = new Date('2026-10-02T06:00:00Z')
    const taken = ['2026-10-02T07:00:00.000Z', '2026-10-02T14:00:00Z']
    expect(nextFreeSlot(schedule, taken, now)?.toISOString()).toBe('2026-10-03T07:00:00.000Z')
  })

  it('leaves a few minutes before a slot', () => {
    const now = new Date('2026-10-02T06:58:00Z') // 08:58
    expect(nextFreeSlot(schedule, [], now)?.toISOString()).toBe('2026-10-02T14:00:00.000Z')
  })

  it('uses only posts_per_day slots, and none when paused', () => {
    expect(
      dailySlots({ ...schedule, slots: ['16:00', '09:00', '12:00'], posts_per_day: 2 }),
    ).toEqual(['09:00', '12:00'])
    expect(nextFreeSlot({ ...schedule, posts_per_day: 0 }, [])).toBeNull()
  })

  it('publishes only on the days of the week chosen', () => {
    const weekdays = { ...schedule, weekdays: [1, 2, 3, 4, 5] } // Monday to Friday
    const friday = new Date('2026-10-02T15:00:00Z') // Friday 17:00, after the last slot
    expect(nextFreeSlot(weekdays, [], friday)?.toISOString()).toBe('2026-10-05T07:00:00.000Z')
    expect(isPublicationDay(weekdays, '2026-10-03')).toBe(false)
    expect(isPublicationDay(weekdays, '2026-10-05')).toBe(true)
  })

  it('publishes every day by default', () => {
    expect(schedule.weekdays).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(() => parseTopicConfig({ schedule: { weekdays: [] } })).toThrow()
  })
})

describe('post length', () => {
  const url = 'https://example.org/a/very/long/path/to/an/article-about-accessibility'

  it('adds the link after a blank line', () => {
    expect(composePost(' Hello ', url)).toBe(`Hello\n\n${url}`)
  })

  it('counts links as Mastodon does', () => {
    expect(publishedLength('mastodon', 'Hello', url)).toBe(5 + 2 + 23)
    expect(publishedLength('bluesky', 'Hello', url)).toBe(5 + 2 + url.length)
    expect(bodyLimit('bluesky', url)).toBe(300 - 2 - url.length)
    expect(bodyLimit('mastodon', url, 1000)).toBe(1000 - 2 - 23)
  })
})

describe('channels of a topic', () => {
  it('drops the channels Glimr no longer publishes to', () => {
    const config = parseTopicConfig({
      channels: [
        { channel: 'x', account_id: 'z1', langs: ['fr'] },
        { channel: 'linkedin', account_id: 'li-1', langs: ['fr'] },
      ],
    })
    expect(config.channels.map((c) => c.channel)).toEqual(['linkedin'])
  })
})

describe('draftChannels', () => {
  it('drafts the default channels, plus the ones the topic publishes to', () => {
    expect(draftChannels(parseTopicConfig({}))).toEqual(['linkedin', 'bluesky', 'mastodon'])
    const config = parseTopicConfig({
      channels: [{ channel: 'discord', account_id: 'd1', langs: ['fr'] }],
    })
    expect(draftChannels(config)).toEqual(['linkedin', 'bluesky', 'mastodon', 'discord'])
  })
})

describe('accounts', () => {
  it('finds the account of a channel and language', () => {
    const config = parseTopicConfig({
      channels: [
        { channel: 'linkedin', account_id: 'li-fr', langs: ['fr'] },
        { channel: 'linkedin', account_id: 'li-en', langs: ['en'] },
        { channel: 'mastodon', account_id: 'me@mastodon.social', langs: ['fr', 'en'] },
      ],
    })
    expect(accountFor(config, 'linkedin', 'en')?.account_id).toBe('li-en')
    expect(accountFor(config, 'mastodon', 'fr')?.account_id).toBe('me@mastodon.social')
    expect(accountFor(config, 'bluesky', 'fr')).toBeUndefined()
  })

  it('refuses two accounts for the same channel and language', () => {
    expect(() =>
      parseTopicConfig({
        channels: [
          { channel: 'bluesky', account_id: 'a', langs: ['fr'] },
          { channel: 'bluesky', account_id: 'b', langs: ['fr', 'en'] },
        ],
      }),
    ).toThrow()
  })

  it('drops entries written by an older version', () => {
    expect(
      parseTopicConfig({ channels: [{ channel: 'linkedin', account_ref: 'x' }] }).channels,
    ).toEqual([])
  })

  it('refuses an unknown time zone', () => {
    expect(() => parseTopicConfig({ schedule: { timezone: 'Mars/Olympus' } })).toThrow()
  })
})

describe('canSchedule', () => {
  const config = parseTopicConfig({
    channels: [
      { channel: 'telegram', account_id: 'tg', langs: ['fr'] },
      { channel: 'mastodon', account_id: 'me@example.social', langs: ['fr'] },
    ],
  })
  const url = 'https://example.com/a'

  it('needs an account for the channel and language', () => {
    const limits = postLimits()
    expect(
      canSchedule(config, { channel: 'telegram', lang: 'fr', body: 'Texte' }, url, limits),
    ).toBe(true)
    expect(
      canSchedule(config, { channel: 'telegram', lang: 'en', body: 'Text' }, url, limits),
    ).toBe(false)
    expect(
      canSchedule(config, { channel: 'bluesky', lang: 'fr', body: 'Texte' }, url, limits),
    ).toBe(false)
  })

  it('needs a text that fits, with the limit of the Mastodon instance', () => {
    const post = { channel: 'mastodon' as const, lang: 'fr' as const, body: 'a'.repeat(600) }
    expect(canSchedule(config, post, url, postLimits())).toBe(false)
    expect(canSchedule(config, post, url, postLimits(1000))).toBe(true)
  })
})

describe('LinkedIn signature and first comment', () => {
  const url = 'https://example.org/article'
  const config = parseTopicConfig({
    linkedin: {
      signature: { fr: 'Je suis Geoffrey.', en: '' },
      first_comment: { fr: 'Lire aussi : https://example.org', en: '' },
    },
  })

  it('adds the signature after the link, separated by a blank line', () => {
    expect(composePost('Texte', url, ' Je suis Geoffrey. ')).toBe(
      `Texte\n\n${url}\n\nJe suis Geoffrey.`,
    )
    expect(composePost('Texte', url, '  ')).toBe(`Texte\n\n${url}`)
  })

  it('counts the signature in the length and takes it from the room left', () => {
    const signature = 'Je suis Geoffrey.'
    const extra = 2 + signature.length
    expect(publishedLength('linkedin', 'Texte', url, signature)).toBe(
      publishedLength('linkedin', 'Texte', url) + extra,
    )
    expect(bodyLimit('linkedin', url, undefined, signature)).toBe(
      bodyLimit('linkedin', url) - extra,
    )
  })

  it('applies the signature to LinkedIn only, per language', () => {
    expect(postSignature(config, 'linkedin', 'fr')).toBe('Je suis Geoffrey.')
    expect(postSignature(config, 'linkedin', 'en')).toBe('')
    expect(postSignature(config, 'bluesky', 'fr')).toBe('')
  })

  it('takes the post choice over the topic default for the first comment', () => {
    expect(firstCommentFor(config, 'linkedin', 'fr', null)).toBe('Lire aussi : https://example.org')
    expect(firstCommentFor(config, 'linkedin', 'fr', '')).toBeNull()
    expect(firstCommentFor(config, 'linkedin', 'fr', 'Autre lien')).toBe('Autre lien')
    expect(firstCommentFor(config, 'linkedin', 'en', null)).toBeNull()
    expect(firstCommentFor(config, 'mastodon', 'fr', 'x')).toBeNull()
  })
})

describe('missingPosts', () => {
  const config = parseTopicConfig({
    output_langs: ['fr', 'en'],
    channels: [
      { channel: 'linkedin', account_id: 'li', langs: ['fr', 'en'] },
      { channel: 'discord', account_id: 'd1', langs: ['en'] },
    ],
  })
  const all = [
    { channel: 'linkedin' as const, lang: 'fr' as const },
    { channel: 'linkedin' as const, lang: 'en' as const },
    { channel: 'bluesky' as const, lang: 'fr' as const },
    { channel: 'bluesky' as const, lang: 'en' as const },
    { channel: 'mastodon' as const, lang: 'fr' as const },
    { channel: 'mastodon' as const, lang: 'en' as const },
    { channel: 'discord' as const, lang: 'en' as const },
  ]

  it('lists the networks and languages the drafting writes that have no post', () => {
    expect(missingPosts(config, all)).toEqual([])
    expect(missingPosts(config, all.slice(0, -1))).toEqual([{ channel: 'discord', lang: 'en' }])
  })

  it('sees a network added without an account, and a language added to the topic', () => {
    const later = parseTopicConfig({
      ...config,
      output_langs: ['fr', 'en', 'de'],
      target_channels: ['facebook'],
    })
    const missing = missingPosts(later, all)
    expect(missing).toContainEqual({ channel: 'facebook', lang: 'fr' })
    expect(missing).toContainEqual({ channel: 'bluesky', lang: 'de' })
    // The LinkedIn account publishes in French and English only: no German post.
    expect(missing).not.toContainEqual({ channel: 'linkedin', lang: 'de' })
  })

  it('ignores the languages the topic does not write in', () => {
    const frOnly = parseTopicConfig({ ...config, output_langs: ['fr'] })
    expect(missingPosts(frOnly, all)).toEqual([])
  })
})

describe('target channels', () => {
  it('drafts the networks aimed at during onboarding, before any account', () => {
    const config = parseTopicConfig({ target_channels: ['discord', 'x', 'facebook'] })
    expect(config.target_channels).toEqual(['discord', 'facebook'])
    expect(draftChannels(config)).toEqual([
      'linkedin',
      'bluesky',
      'mastodon',
      'facebook',
      'discord',
    ])
  })
})

describe('draftTargets', () => {
  it('writes a channel with accounts only in their languages', () => {
    const config = parseTopicConfig({
      output_langs: ['fr', 'en'],
      channels: [{ channel: 'linkedin', account_id: 'li', langs: ['fr'] }],
    })
    expect(channelLangs(config, 'linkedin')).toEqual(['fr'])
    expect(channelLangs(config, 'bluesky')).toEqual(['fr', 'en'])
    expect(draftTargets(config)[0]).toEqual({ channel: 'linkedin', langs: ['fr'] })
  })

  it('leaves out a channel whose accounts publish in no language of the topic', () => {
    const config = parseTopicConfig({
      output_langs: ['fr'],
      channels: [{ channel: 'discord', account_id: 'd', langs: ['en'] }],
    })
    expect(draftTargets(config).map((t) => t.channel)).not.toContain('discord')
  })
})
