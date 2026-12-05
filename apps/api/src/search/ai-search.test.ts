import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'
import type { ComposeModel } from '../compose/model'
import { aiSearchContent, aiSearchSystemPrompt, pickResults, runAiSearch } from './ai-search'
import type { SearchItem } from './items'

const item = (id: string, title: string, summary = ''): SearchItem => ({
  item_id: id,
  status: 'published',
  kind: 'tool',
  title,
  canonical_url: `https://www.example.com/${id}`,
  date: '2026-11-20T10:00:00Z',
  summaries: summary ? [{ lang: 'fr', summary }] : [],
})

const ITEMS = [
  item('i1', 'Shot-scraper', 'Un outil GitHub pour faire des captures d’écran de pages.'),
  item('i2', 'Contrast checker', 'Vérifier le contraste.'),
]

function fakeDb(state: { status: string; spent: number; key?: string }) {
  const updates: Record<string, unknown>[] = []
  const usage: Record<string, unknown>[] = []
  const ok = <T>(data: T) => Promise.resolve({ data, error: null })
  const db = {
    from(table: string) {
      if (table === 'usage_log')
        return { insert: (r: Record<string, unknown>) => (usage.push(r), ok(null)) }
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () =>
              ok({
                id: 's1',
                topic_id: 't1',
                query: 'un outil GitHub qui faisait des captures d’écran',
                scope: 'published',
                ui_lang: 'fr',
                status: state.status,
                topic: { workspace_id: 'w1', config: {}, monthly_budget_usd: 10 },
              }),
          }),
        }),
        update: (fields: Record<string, unknown>) => ({
          eq: () => (updates.push(fields), ok(null)),
        }),
      }
    },
    rpc(name: string) {
      if (name === 'topic_month_usage') return ok([{ cost_usd: state.spent }])
      if (name === 'workspace_provided_status_for_jobs') return ok([{ provided: false }])
      return ok(state.key ? [{ provider: 'anthropic', secret: state.key }] : [])
    },
  } as unknown as SupabaseClient
  return { db, updates, usage }
}

const usage = {
  input_tokens: 900,
  output_tokens: 60,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
}
const model: ComposeModel = async () => ({
  ok: true,
  output: {
    results: [
      { n: 1, reason: 'Outil GitHub de captures d’écran.' },
      { n: 1, reason: 'Doublon.' },
      { n: 7, reason: 'N’existe pas.' },
    ],
  } as never,
  usage,
  model: 'claude-haiku-5-5',
})

describe('AI search', () => {
  it('describes only the mechanics, with the reasons in the person’s language', () => {
    const prompt = aiSearchSystemPrompt('fr')
    expect(prompt).toContain('written in French')
    expect(prompt).toContain('never invent an item')
  })

  it('numbers the items with their host, kind, date and summary', () => {
    const content = aiSearchContent('captures', ITEMS, 'fr')
    expect(content).toContain('[1] Shot-scraper\nexample.com · tool · 2026-11-20\nUn outil GitHub')
    expect(content).toContain('[2] Contrast checker')
    expect(content.endsWith('What the person is looking for:\ncaptures')).toBe(true)
  })

  it('keeps existing numbers once, in order', () => {
    expect(
      pickResults(
        {
          results: [
            { n: 2, reason: ' B ' },
            { n: 0, reason: 'none' },
            { n: 2, reason: 'again' },
            { n: 1, reason: 'A' },
          ],
        },
        ITEMS,
      ),
    ).toEqual([
      { item_id: 'i2', reason: 'B' },
      { item_id: 'i1', reason: 'A' },
    ])
  })

  it('stores the items found and logs the cost', async () => {
    const { db, updates, usage: log } = fakeDb({ status: 'pending', spent: 0, key: 'sk' })
    expect(await runAiSearch(db, 's1', model, async () => ITEMS)).toBe('done')
    expect(updates[0]).toEqual({
      status: 'done',
      error: null,
      result: {
        items: [{ item_id: 'i1', reason: 'Outil GitHub de captures d’écran.' }],
        searched: 2,
        truncated: false,
      },
    })
    expect(log[0]).toMatchObject({
      operation: 'item_search',
      topic_id: 't1',
      model: 'claude-haiku-5-5',
    })
  })

  it('spends nothing when the scope is empty', async () => {
    const { db, updates, usage: log } = fakeDb({ status: 'pending', spent: 0, key: 'sk' })
    expect(await runAiSearch(db, 's1', model, async () => [])).toBe('done')
    expect(updates[0]).toMatchObject({ result: { items: [], searched: 0 } })
    expect(log).toEqual([])
  })

  it('stops on budget or without key, and skips what is not pending', async () => {
    const load = async () => ITEMS
    expect(
      await runAiSearch(fakeDb({ status: 'pending', spent: 10, key: 'sk' }).db, 's1', model, load),
    ).toBe('budget_exceeded')
    const noKey = fakeDb({ status: 'pending', spent: 0 })
    expect(await runAiSearch(noKey.db, 's1', model, load)).toBe('missing_credential')
    expect(noKey.updates[0]).toMatchObject({
      status: 'failed',
      error: 'missing_credential:anthropic',
    })
    expect(
      await runAiSearch(fakeDb({ status: 'done', spent: 0, key: 'sk' }).db, 's1', model, load),
    ).toBe('skipped')
  })
})
