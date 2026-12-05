import { AI_SEARCH_QUERY_MAX, SEARCH_MAX_ITEMS, SEARCH_SCOPES } from '@glimr/shared'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import type { AppEnv } from '../env'
import { scheduledItemIds } from '../lib/scheduled'
import { parseJson } from '../lib/validation'
import { loadSearchItems } from '../search/items'

const scopeQuery = z.object({ scope: z.enum(SEARCH_SCOPES).default('all') })

const newSearch = z.object({
  query: z.string().trim().min(3).max(AI_SEARCH_QUERY_MAX),
  scope: z.enum(SEARCH_SCOPES).default('all'),
  ui_lang: z.enum(['fr', 'en']).default('fr'),
})

interface StoredResult {
  items: { item_id: string; reason: string }[]
  searched: number
  truncated: boolean
}

/**
 * Search of the news watch, mounted under /topics. Keywords: the board searches the index
 * itself, as the person types. AI: the person asks (RLS: member of the topic), a job reads
 * the items and stores the matching ones, the board polls.
 */
export const search = new Hono<AppEnv>()
  .get('/:topicId/search-index', async (c) => {
    const query = scopeQuery.safeParse(c.req.query())
    if (!query.success) throw new HTTPException(400, { message: z.prettifyError(query.error) })
    const topicId = c.req.param('topicId')
    const [items, scheduled] = await Promise.all([
      loadSearchItems(c.var.db, topicId, query.data.scope, SEARCH_MAX_ITEMS),
      scheduledItemIds(c.var.db, topicId),
    ])
    const isScheduled = new Set(scheduled)
    return c.json(items.map((item) => ({ ...item, scheduled: isScheduled.has(item.item_id) })))
  })

  .post('/:topicId/item-searches', async (c) => {
    const body = await parseJson(newSearch, c.req.raw)
    const { data, error } = await c.var.db
      .from('item_searches')
      .insert({ topic_id: c.req.param('topicId'), ...body })
      .select('id, status')
      .single()
    if (error) throw error
    await c.env.JOBS.send({ type: 'ai-search', searchId: data.id })
    return c.json(data, 202)
  })

  /** The search, with what the board shows of each item found (read through RLS). */
  .get('/:topicId/item-searches/:id', async (c) => {
    const topicId = c.req.param('topicId')
    const { data, error } = await c.var.db
      .from('item_searches')
      .select('id, status, result, error')
      .eq('topic_id', topicId)
      .eq('id', c.req.param('id'))
      .maybeSingle<{
        id: string
        status: string
        result: StoredResult | null
        error: string | null
      }>()
    if (error) throw error
    if (!data) throw new HTTPException(404, { message: 'Search not found' })
    const found = data.result?.items ?? []
    if (!found.length) return c.json({ ...data, items: [] })

    const { data: rows, error: rowsError } = await c.var.db
      .from('item_topics')
      .select(
        'item_id, status, kind, validated_at, item:items!inner (canonical_url, title, published_at, discovered_at)',
      )
      .eq('topic_id', topicId)
      .eq('module', 'curation')
      .in(
        'item_id',
        found.map((f) => f.item_id),
      )
      .returns<
        {
          item_id: string
          status: string
          kind: string | null
          validated_at: string | null
          item: {
            canonical_url: string
            title: string
            published_at: string | null
            discovered_at: string
          }
        }[]
      >()
    if (rowsError) throw rowsError
    const byId = new Map(rows.map((row) => [row.item_id, row]))
    const scheduled = new Set(await scheduledItemIds(c.var.db, topicId))
    // In the order of the search; an item removed since is left out.
    const items = found.flatMap(({ item_id, reason }) => {
      const row = byId.get(item_id)
      if (!row) return []
      return [
        {
          item_id,
          reason,
          status: row.status,
          scheduled: scheduled.has(item_id),
          kind: row.kind,
          title: row.item.title,
          canonical_url: row.item.canonical_url,
          date: row.item.published_at ?? row.validated_at ?? row.item.discovered_at,
        },
      ]
    })
    return c.json({ ...data, items })
  })
