import { parseTopicConfig } from '@glimr/shared'
import { describe, expect, it } from 'vitest'
import {
  collect,
  collectionWindowStart,
  toIngestRows,
  type CollectStore,
  type IngestRow,
} from './collect'
import { SourceError, type Adapter, type CollectSource } from './types'

const now = new Date('2026-10-10T12:00:00Z')
const config = parseTopicConfig({})

function source(overrides: Partial<CollectSource>): CollectSource {
  return {
    id: 's',
    topic_id: 't',
    workspace_id: 'w',
    module: 'curation',
    type: 'rss',
    label: 'Feed',
    config: {},
    active: true,
    default_kind: null,
    interval_hours: null,
    last_run_at: null,
    run_requested_at: null,
    topic_config: config,
    ...overrides,
  }
}

function memoryStore(sources: CollectSource[], toSort = 0) {
  const ingested: Record<string, IngestRow[]> = {}
  const runs: Record<string, string | null> = {}
  const usage: unknown[] = []
  const invalid: string[] = []
  const modules: string[] = []
  const ok: string[] = []
  const store: CollectStore = {
    activeSources: async () => sources,
    toSort: async () => toSort,
    credentials: async (workspaceId) => (workspaceId === 'w' ? { exa: 'key' } : {}),
    markCredentialInvalid: async (workspaceId, provider) => {
      invalid.push(`${workspaceId}/${provider}`)
    },
    markCredentialOk: async (workspaceId, provider) => {
      ok.push(`${workspaceId}/${provider}`)
    },
    ingest: async (topicId, rows, module) => {
      modules.push(module)
      ingested[topicId] = [...(ingested[topicId] ?? []), ...rows]
      return { new_items: rows.length, linked: rows.length, duplicates: 0, reopened: 0, known: 0 }
    },
    finishRun: async (id, { error }) => {
      runs[id] = error
    },
    logUsage: async (_s, entries) => {
      usage.push(...entries)
    },
  }
  return { store, ingested, runs, usage, invalid, ok, modules }
}

describe('toIngestRows', () => {
  it('normalises URLs, drops invalid ones and duplicates within a batch', () => {
    const rows = toIngestRows([
      { url: 'http://www.example.org/a/?utm_source=x', title: 'A' },
      { url: 'https://example.org/a', title: 'A again' },
      { url: 'mailto:x@example.org', title: 'Mail' },
    ])
    expect(rows.map((r) => [r.canonical_url, r.title])).toEqual([['https://example.org/a', 'A']])
  })
})

describe('collectionWindowStart', () => {
  it('uses the max age for a first run, and the last run minus an overlap afterwards', () => {
    expect(collectionWindowStart(source({}), now).toISOString()).toBe('2026-09-10T12:00:00.000Z')
    expect(
      collectionWindowStart(source({ last_run_at: '2026-10-09T12:00:00Z' }), now).toISOString(),
    ).toBe('2026-10-07T12:00:00.000Z')
  })
})

describe('collect', () => {
  it('runs due sources only, ingests per topic and records errors without stopping', async () => {
    const sources = [
      source({ id: 'never-ran', type: 'rss' }),
      source({ id: 'failing', type: 'exa', last_run_at: '2026-10-01T00:00:00Z' }),
      source({ id: 'recent', type: 'rss', last_run_at: '2026-10-10T11:00:00Z' }),
      source({ id: 'inactive', type: 'rss', active: false }),
    ]
    const { store, ingested, runs, usage, invalid } = memoryStore(sources)
    const rss: Adapter = async () => ({ items: [{ url: 'https://example.org/x', title: 'X' }] })
    const exa: Adapter = async () => {
      throw new SourceError('invalid_credential', 'exa')
    }

    const reports = await collect({ store, adapters: { rss, exa }, now })

    expect(reports.map((r) => r.source_id).sort()).toEqual(['failing', 'never-ran'])
    expect(runs).toEqual({ 'never-ran': null, failing: 'invalid_credential:exa' })
    expect(invalid).toEqual(['w/exa'])
    expect(ingested.t?.map((r) => r.canonical_url)).toEqual(['https://example.org/x'])
    expect(usage).toEqual([])
  })

  it('drops the conversations of excluded and own accounts', async () => {
    const topic_config = parseTopicConfig({
      modules: { engagement: true },
      engagement: { excluded_accounts: ['@Teammate'] },
    })
    const { store, ingested } = memoryStore([
      source({ module: 'engagement', type: 'bluesky', topic_config }),
    ])
    store.ownAccounts = async () => ['me.bsky.social']
    const post = (author: string) => ({
      url: `https://bsky.app/profile/${author}/post/1`,
      title: author,
      meta: { platform: 'bluesky' as const, author },
    })
    const bluesky: Adapter = async () => ({
      items: [post('Me.bsky.social'), post('teammate'), post('someone.bsky.social')],
    })
    const reports = await collect({ store, adapters: { bluesky }, now })
    expect(reports[0]?.collected).toBe(1)
    expect(ingested.t?.map((r) => r.title)).toEqual(['someone.bsky.social'])
  })

  it('marks the Exa key as checked after a successful collection, once per pass', async () => {
    const { store, ok, invalid } = memoryStore([
      source({ id: 'a', type: 'exa' }),
      source({ id: 'b', type: 'exa' }),
      source({ id: 'c', type: 'rss' }),
    ])
    const empty: Adapter = async () => ({ items: [] })
    await collect({ store, adapters: { exa: empty, rss: empty }, now })
    expect(ok).toEqual(['w/exa'])
    expect(invalid).toEqual([])
  })

  it('never ingests items from a site excluded from the topic', async () => {
    const excludedConfig = parseTopicConfig({ collection: { excluded_domains: ['rival.com'] } })
    const { store, ingested } = memoryStore([source({ id: 'a', topic_config: excludedConfig })])
    const rss: Adapter = async () => ({
      items: [
        { url: 'https://blog.rival.com/post', title: 'Rival' },
        { url: 'https://example.org/ok', title: 'Kept' },
      ],
    })
    await collect({ store, adapters: { rss }, now })
    expect(ingested.t?.map((r) => r.canonical_url)).toEqual(['https://example.org/ok'])
  })

  it('passes the workspace keys to the adapters', async () => {
    const { store } = memoryStore([source({ id: 'a', type: 'exa' })])
    let received: unknown
    const exa: Adapter = async (_source, ctx) => {
      received = ctx.secrets
      return { items: [] }
    }
    await collect({ store, adapters: { exa }, now })
    expect(received).toEqual({ exa: 'key' })
  })

  it('runs engagement sources only when engagement is on, and links their items to it', async () => {
    const off = parseTopicConfig({})
    const on = parseTopicConfig({ modules: { engagement: true } })
    const conversations: Adapter = async () => ({
      items: [
        { url: 'https://news.ycombinator.com/item?id=1', title: 'Ask HN', meta: { points: 3 } },
      ],
    })
    const quiet = memoryStore([
      source({ id: 'a', module: 'engagement', type: 'hackernews', topic_config: off }),
    ])
    await collect({ store: quiet.store, adapters: { hackernews: conversations }, now })
    expect(quiet.runs).toEqual({})

    const busy = memoryStore([
      source({ id: 'a', module: 'engagement', type: 'hackernews', topic_config: on }),
    ])
    await collect({ store: busy.store, adapters: { hackernews: conversations }, now })
    expect(busy.modules).toEqual(['engagement'])
    expect(busy.ingested.t?.[0]?.meta).toEqual({ points: 3 })
  })

  it('waits while too much is left to sort, unless asked to collect now', async () => {
    const config = parseTopicConfig({ collection: { pause_above: 50 } })
    const rss: Adapter = async () => ({ items: [{ url: 'https://example.org/a', title: 'A' }] })
    const full = memoryStore([source({ id: 'a', topic_config: config })], 50)
    await collect({ store: full.store, adapters: { rss }, now })
    expect(full.runs).toEqual({})

    const asked = memoryStore([source({ id: 'a', topic_config: config })], 50)
    await collect({ store: asked.store, adapters: { rss }, now, onlySourceIds: ['a'] })
    expect(asked.runs).toEqual({ a: null })

    const below = memoryStore([source({ id: 'a', topic_config: config })], 49)
    await collect({ store: below.store, adapters: { rss }, now })
    expect(below.runs).toEqual({ a: null })
  })

  it('reads conversations over the engagement window, not the curation one', () => {
    const cfg = parseTopicConfig({ engagement: { max_age_days: 7 } })
    expect(
      collectionWindowStart(source({ module: 'engagement', topic_config: cfg }), now).toISOString(),
    ).toBe('2026-10-03T12:00:00.000Z')
  })

  it('pauses the sources of a topic whose curation is turned off', async () => {
    const noCuration = parseTopicConfig({ modules: { curation: false, engagement: true } })
    const { store, runs } = memoryStore([
      source({ id: 'paused', topic_config: noCuration }),
      source({ id: 'running' }),
    ])
    const adapters = { rss: async () => ({ items: [] }) }
    await collect({ store, adapters, now })
    await collect({ store, adapters, now, onlySourceIds: ['paused'] })
    expect(Object.keys(runs)).toEqual(['running'])
  })

  it('"collect now" runs the requested source even when it is not due', async () => {
    const { store, runs } = memoryStore([
      source({ id: 'recent', last_run_at: '2026-10-10T11:30:00Z' }),
      source({ id: 'due' }),
    ])
    await collect({
      store,
      adapters: { rss: async () => ({ items: [] }) },
      now,
      onlySourceIds: ['recent'],
    })
    expect(Object.keys(runs)).toEqual(['recent'])
  })

  it('logs provider usage and hides unexpected error details', async () => {
    const { store, runs, usage } = memoryStore([
      source({ id: 'a', type: 'exa' }),
      source({ id: 'b', type: 'github' }),
    ])
    const exa: Adapter = async () => ({
      items: [],
      usage: [{ provider: 'exa', operation: 'search', units: { searches: 1 }, cost_usd: 0.007 }],
    })
    const github: Adapter = async () => {
      throw new TypeError('secret stack trace')
    }
    const errors = console.error
    console.error = () => {}
    await collect({ store, adapters: { exa, github }, now })
    console.error = errors
    expect(usage).toHaveLength(1)
    expect(runs).toEqual({ a: null, b: 'unexpected' })
  })

  it('caps the number of sources per run, oldest first', async () => {
    const sources = Array.from({ length: 5 }, (_, i) =>
      source({ id: `s${i}`, last_run_at: `2026-09-0${5 - i}T00:00:00Z` }),
    )
    const { store } = memoryStore(sources)
    const reports = await collect({
      store,
      adapters: { rss: async () => ({ items: [] }) },
      now,
      maxSources: 2,
    })
    expect(reports.map((r) => r.source_id)).toEqual(['s4', 's3'])
  })
})
