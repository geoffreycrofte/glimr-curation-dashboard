import {
  AI_SEARCH_MAX_ITEMS,
  AI_SEARCH_MAX_RESULTS,
  claudeCostUsd,
  langName,
  parseTopicConfig,
  SEARCH_SCOPES,
  type SearchScope,
} from '@glimr/shared'
import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import type { ComposeModel } from '../compose/model'
import { missingKeyError } from '../lib/key-error'
import { loadSearchItems, type SearchItem } from './items'

export const AI_SEARCH_PROMPT_VERSION = 'item-search-v1'

export const aiSearchOutputSchema = z.object({
  results: z
    .array(
      z.object({
        n: z.number().int().describe('Number of the item in the list'),
        reason: z.string().describe('One short sentence: what in the item matches the request'),
      }),
    )
    .describe(
      `The items that match, the best first, at most ${AI_SEARCH_MAX_RESULTS}; empty if none`,
    ),
})
export type AiSearchOutput = z.infer<typeof aiSearchOutputSchema>

/** What the tool does with the list: find what the person describes, nothing more. */
export function aiSearchSystemPrompt(uiLang: 'fr' | 'en'): string {
  return `You help a person find again items (articles, tools, resources) in a numbered list of items they collected. They describe what they remember in their own words, in any language.
- Return the numbers of the items that match the description, the best match first, at most ${AI_SEARCH_MAX_RESULTS}.
- Match on meaning, not only on words: a description may use other words or another language than the item.
- Only use the list: never invent an item, a number or a fact. If nothing matches, return an empty list.
- For each item, one short sentence saying what in its title or summary matches the description, written in ${langName(uiLang, 'en')}.`
}

const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** The list the model reads: one numbered block per item, its summary in the person's language first. */
export function aiSearchContent(query: string, items: SearchItem[], uiLang: string): string {
  const blocks = items.map((item, index) => {
    const summary = item.summaries.find((s) => s.lang === uiLang) ?? item.summaries.find(() => true)
    const meta = [host(item.canonical_url), item.kind, item.date?.slice(0, 10)]
      .filter(Boolean)
      .join(' · ')
    return `[${index + 1}] ${item.title}\n${meta}${summary ? `\n${summary.summary}` : ''}`
  })
  return `Items:\n\n${blocks.join('\n\n')}\n\nWhat the person is looking for:\n${query}`
}

/** Keeps the numbers that exist, once each, in the model's order. */
export function pickResults(
  output: AiSearchOutput,
  items: SearchItem[],
): { item_id: string; reason: string }[] {
  const seen = new Set<number>()
  const picked: { item_id: string; reason: string }[] = []
  for (const { n, reason } of output.results) {
    const item = items[n - 1]
    if (!item || seen.has(n)) continue
    seen.add(n)
    picked.push({ item_id: item.item_id, reason: reason.trim().slice(0, 400) })
    if (picked.length >= AI_SEARCH_MAX_RESULTS) break
  }
  return picked
}

interface SearchRow {
  id: string
  topic_id: string
  query: string
  scope: string
  ui_lang: 'fr' | 'en'
  status: string
  topic: { workspace_id: string; config: unknown; monthly_budget_usd: number }
}

type LoadItems = typeof loadSearchItems

/** Job: finds the items a description in natural language points to. `db` uses the secret key. */
export async function runAiSearch(
  db: SupabaseClient,
  searchId: string,
  model: ComposeModel,
  loadItems: LoadItems = loadSearchItems,
): Promise<string> {
  const { data: row, error } = await db
    .from('item_searches')
    .select(
      'id, topic_id, query, scope, ui_lang, status, topic:topics!inner (workspace_id, config, monthly_budget_usd)',
    )
    .eq('id', searchId)
    .maybeSingle<SearchRow>()
  if (error) throw error
  if (!row || row.status !== 'pending') return 'skipped'
  const finish = async (fields: Record<string, unknown>) => {
    const { error: updateError } = await db.from('item_searches').update(fields).eq('id', searchId)
    if (updateError) throw updateError
  }

  const scope: SearchScope = (SEARCH_SCOPES as readonly string[]).includes(row.scope)
    ? (row.scope as SearchScope)
    : 'published'
  // One more than read: tells whether older items were left out.
  const items = await loadItems(
    db,
    row.topic_id,
    scope,
    AI_SEARCH_MAX_ITEMS + 1,
    row.topic.workspace_id,
  )
  const truncated = items.length > AI_SEARCH_MAX_ITEMS
  const candidates = items.slice(0, AI_SEARCH_MAX_ITEMS)
  if (!candidates.length) {
    await finish({ status: 'done', error: null, result: { items: [], searched: 0, truncated } })
    return 'done'
  }

  const { data: usage, error: usageError } = await db.rpc('topic_month_usage', {
    p_topic_id: row.topic_id,
  })
  if (usageError) throw usageError
  const spent = ((usage ?? []) as { cost_usd: number | string }[]).reduce(
    (sum, r) => sum + Number(r.cost_usd),
    0,
  )
  if (spent >= Number(row.topic.monthly_budget_usd)) {
    await finish({ status: 'failed', error: 'budget_exceeded' })
    return 'budget_exceeded'
  }
  const { data: keys, error: keysError } = await db.rpc('workspace_credentials_for_jobs', {
    p_workspace_id: row.topic.workspace_id,
  })
  if (keysError) throw keysError
  const apiKey = ((keys ?? []) as { provider: string; secret: string }[]).find(
    (k) => k.provider === 'anthropic',
  )?.secret
  if (!apiKey) {
    await finish({
      status: 'failed',
      error: await missingKeyError(db, row.topic.workspace_id, 'anthropic'),
    })
    return 'missing_credential'
  }

  // Reading a list and pointing at lines: the triage model is enough.
  const modelId = parseTopicConfig(row.topic.config).ai.triage_model
  const result = await model<AiSearchOutput>({
    apiKey,
    model: modelId,
    effort: 'low',
    system: aiSearchSystemPrompt(row.ui_lang),
    content: aiSearchContent(row.query, candidates, row.ui_lang),
    schema: aiSearchOutputSchema,
  })
  if (result.usage) {
    const used = result.model ?? modelId
    const { error: logError } = await db.from('usage_log').insert({
      workspace_id: row.topic.workspace_id,
      topic_id: row.topic_id,
      provider: 'anthropic',
      model: used,
      operation: 'item_search',
      units: { ...result.usage, prompt_version: AI_SEARCH_PROMPT_VERSION },
      cost_usd: claudeCostUsd(used, result.usage),
    })
    if (logError) throw logError
  }
  if (!result.ok) {
    await finish({ status: 'failed', error: result.error })
    return result.error
  }
  await finish({
    status: 'done',
    error: null,
    result: {
      items: pickResults(result.output, candidates),
      searched: candidates.length,
      truncated,
    },
  })
  return 'done'
}
