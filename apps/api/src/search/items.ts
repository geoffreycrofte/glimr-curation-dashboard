import { SEARCH_SCOPE_STATUSES, type Lang, type SearchScope } from '@glimr/shared'
import type { SupabaseClient } from '@supabase/supabase-js'

/** What a search reads of an item: enough to find it, little enough to load many. */
export interface SearchItem {
  item_id: string
  status: string
  kind: string | null
  title: string
  canonical_url: string
  /** When it was published, validated or found: the date shown in the results. */
  date: string | null
  summaries: { lang: Lang; summary: string }[]
}

/** A summary's start is enough to recognise an item. */
const SUMMARY_CHARS = 500
/** PostgREST returns 1000 rows at most per request. */
const PAGE = 1000

interface Row {
  item_id: string
  status: string
  kind: string | null
  validated_at: string | null
  item: {
    canonical_url: string
    title: string
    published_at: string | null
    discovered_at: string
    summaries: { lang: Lang; summary: string; workspace_id: string }[]
  }
}

/**
 * The items of a topic's news watch in a search scope, the most recent first. With the
 * person's client, RLS keeps the summaries to their workspaces; a job (secret key) passes
 * the topic's workspace to keep its summaries only.
 */
export async function loadSearchItems(
  db: SupabaseClient,
  topicId: string,
  scope: SearchScope,
  limit: number,
  workspaceId?: string,
): Promise<SearchItem[]> {
  const rows: Row[] = []
  for (let from = 0; from < limit; from += PAGE) {
    const to = Math.min(from + PAGE, limit) - 1
    const { data, error } = await db
      .from('item_topics')
      .select(
        'item_id, status, kind, validated_at, ' +
          'item:items!inner (canonical_url, title, published_at, discovered_at, summaries (lang, summary, workspace_id))',
      )
      .eq('topic_id', topicId)
      .eq('module', 'curation')
      .in('status', [...SEARCH_SCOPE_STATUSES[scope]])
      .order('created_at', { ascending: false })
      .order('item_id')
      .range(from, to)
      .returns<Row[]>()
    if (error) throw error
    rows.push(...data)
    if (data.length < to - from + 1) break
  }
  return rows.map((row) => ({
    item_id: row.item_id,
    status: row.status,
    kind: row.kind,
    title: row.item.title,
    canonical_url: row.item.canonical_url,
    date: row.item.published_at ?? row.validated_at ?? row.item.discovered_at,
    summaries: row.item.summaries
      .filter((s) => !workspaceId || s.workspace_id === workspaceId)
      .map((s) => ({ lang: s.lang, summary: s.summary.trim().slice(0, SUMMARY_CHARS) })),
  }))
}
