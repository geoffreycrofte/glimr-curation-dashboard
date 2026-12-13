import {
  backlogLimitOf,
  isBacklogFull,
  isExcludedUrl,
  isSourceDue,
  normalizeAccount,
  normalizeUrl,
  parseErrorCode,
  requiredProvider,
  type ConversationMeta,
  type Provider,
  type SourceRunStats,
} from '@glimr/shared'
import {
  SourceError,
  type Adapter,
  type CollectSecrets,
  type CollectSource,
  type CollectedItem,
  type UsageEntry,
} from './types'

export interface IngestRow {
  canonical_url: string
  title: string
  content: string | null
  published_at: string | null
  source_lang: string | null
  kind: string | null
  change_signature: string | null
  meta?: ConversationMeta
}

export interface IngestStats {
  new_items: number
  linked: number
  duplicates: number
  reopened: number
  known: number
}

/** Persistence used by the collector (Supabase with the secret key in production). */
export interface CollectStore {
  activeSources(): Promise<CollectSource[]>
  /** Decrypted keys of a workspace (Connections page). */
  credentials(workspaceId: string): Promise<CollectSecrets>
  /**
   * The workspace's own accounts on the networks it publishes to (Bluesky handles…):
   * their posts are never proposed as conversations.
   */
  ownAccounts?(workspaceId: string): Promise<string[]>
  /** A provider rejected the workspace key: shown on the Connections page. */
  markCredentialInvalid(workspaceId: string, provider: Provider): Promise<void>
  /**
   * A provider accepted the workspace key during collection. Exa has no free check
   * when the key is saved: this is how its key becomes "checked".
   */
  markCredentialOk(workspaceId: string, provider: Provider): Promise<void>
  /** Why a key is missing: a quota of Glimr's offers, or a key to set in Connexions. */
  missingKeyError?(workspaceId: string, provider: string): Promise<string>
  /** Items (or conversations) of a topic's tool still to sort (status `new`). */
  toSort(topicId: string, module: CollectSource['module']): Promise<number>
  /** Links the rows to the topic for the tool of their source. */
  ingest(topicId: string, rows: IngestRow[], module: CollectSource['module']): Promise<IngestStats>
  finishRun(
    sourceId: string,
    result: { at: Date; error: string | null; stats: SourceRunStats | null },
  ): Promise<void>
  logUsage(source: CollectSource, usage: UsageEntry[]): Promise<void>
}

export interface SourceReport {
  source_id: string
  topic_id: string
  module: CollectSource['module']
  label: string
  collected: number
  stats?: IngestStats
  error?: string
}

/** Bounds the work of one cron invocation (time and Workers subrequests). */
export const MAX_SOURCES_PER_RUN = 10
/** Re-read a little before the last run, for entries published late or dated in the past. */
const OVERLAP_MS = 2 * 24 * 3600 * 1000

function emptyStats(): IngestStats {
  return { new_items: 0, linked: 0, duplicates: 0, reopened: 0, known: 0 }
}

export function collectionWindowStart(source: CollectSource, now: Date): Date {
  // Conversations age faster than articles: the engagement tool has its own limit.
  const maxAgeDays =
    source.module === 'engagement'
      ? source.topic_config.engagement.max_age_days
      : source.topic_config.collection.max_age_days
  const maxAge = new Date(now.getTime() - maxAgeDays * 86400 * 1000)
  if (!source.last_run_at) return maxAge
  const sinceLastRun = new Date(Date.parse(source.last_run_at) - OVERLAP_MS)
  return sinceLastRun > maxAge ? sinceLastRun : maxAge
}

export function toIngestRows(items: CollectedItem[]): IngestRow[] {
  const rows = new Map<string, IngestRow>()
  for (const item of items) {
    let canonical: string
    try {
      canonical = normalizeUrl(item.url)
    } catch {
      continue
    }
    if (rows.has(canonical)) continue
    rows.set(canonical, {
      canonical_url: canonical,
      title: item.title,
      content: item.content ?? null,
      published_at: item.published_at ?? null,
      source_lang: item.source_lang ?? null,
      kind: item.kind ?? null,
      change_signature: item.change_signature ?? null,
      ...(item.meta ? { meta: item.meta } : {}),
    })
  }
  return [...rows.values()]
}

/**
 * One collection pass: runs the due sources (oldest run first), ingests their items,
 * records the outcome on each source. A failing source never stops the others.
 */
export async function collect(deps: {
  store: CollectStore
  adapters: Record<string, Adapter>
  now?: Date
  maxSources?: number
  /** "Collect now": run these sources whatever their schedule. */
  onlySourceIds?: string[]
}): Promise<SourceReport[]> {
  const now = deps.now ?? new Date()
  const only = deps.onlySourceIds
  const candidates = (await deps.store.activeSources())
    // A source runs only while the tool it feeds is on for its topic.
    .filter((s) => s.topic_config.modules[s.module])
    .filter((s) => (only ? only.includes(s.id) : isSourceDue(s, s.topic_config, now)))
  // Too much left to sort: the scheduled runs of that tool wait (they stay due, so they
  // resume by themselves below the limit). "Collect now" is asked for: it always runs.
  const full = new Map<string, Promise<boolean>>()
  const waits = (s: CollectSource) => {
    const limit = backlogLimitOf(s.topic_config, s.module)
    if (only || limit === null) return Promise.resolve(false)
    const key = `${s.topic_id}/${s.module}`
    let answer = full.get(key)
    if (!answer) {
      answer = deps.store.toSort(s.topic_id, s.module).then((n) => isBacklogFull(n, limit))
      full.set(key, answer)
    }
    return answer
  }
  const waiting = await Promise.all(candidates.map(waits))
  const due = candidates
    .filter((_, i) => !waiting[i])
    .sort((a, b) => (a.last_run_at ?? '').localeCompare(b.last_run_at ?? ''))
    .slice(0, deps.maxSources ?? MAX_SOURCES_PER_RUN)

  const secretsByWorkspace = new Map<string, Promise<CollectSecrets>>()
  const secretsOf = (workspaceId: string) => {
    let secrets = secretsByWorkspace.get(workspaceId)
    if (!secrets) {
      secrets = deps.store.credentials(workspaceId)
      secretsByWorkspace.set(workspaceId, secrets)
    }
    return secrets
  }
  const accountsByWorkspace = new Map<string, Promise<string[]>>()
  const ownAccountsOf = (workspaceId: string) => {
    let accounts = accountsByWorkspace.get(workspaceId)
    if (!accounts) {
      accounts = deps.store.ownAccounts?.(workspaceId) ?? Promise.resolve([])
      accountsByWorkspace.set(workspaceId, accounts)
    }
    return accounts
  }

  // Once per workspace and provider and per pass: the first successful use is enough.
  const confirmed = new Set<string>()

  const reports: SourceReport[] = []
  for (const source of due) {
    const report: SourceReport = {
      source_id: source.id,
      topic_id: source.topic_id,
      module: source.module,
      label: source.label,
      collected: 0,
    }
    try {
      const adapter = deps.adapters[source.type]
      if (!adapter) throw new SourceError('invalid_config')
      const result = await adapter(source, {
        since: collectionWindowStart(source, now),
        secrets: await secretsOf(source.workspace_id),
      })
      if (result.usage?.length) await deps.store.logUsage(source, result.usage)
      const provider = requiredProvider(source.type)
      if (provider && !confirmed.has(`${source.workspace_id}/${provider}`)) {
        confirmed.add(`${source.workspace_id}/${provider}`)
        await deps.store.markCredentialOk(source.workspace_id, provider)
      }
      // Sites excluded from the topic are never proposed, whatever the source.
      const excluded = source.topic_config.collection.excluded_domains
      // Conversations: never the person's own posts, nor those of the accounts they exclude.
      const accounts =
        source.module === 'engagement'
          ? new Set([
              ...source.topic_config.engagement.excluded_accounts,
              ...(await ownAccountsOf(source.workspace_id)),
            ])
          : null
      const rows = toIngestRows(
        result.items.filter(
          (i) =>
            !isExcludedUrl(i.url, excluded) &&
            !(accounts && i.meta?.author && accounts.has(normalizeAccount(i.meta.author))),
        ),
      )
      report.collected = rows.length
      const stats = rows.length
        ? await deps.store.ingest(source.topic_id, rows, source.module)
        : emptyStats()
      report.stats = stats
      await deps.store.finishRun(source.id, {
        at: now,
        error: null,
        stats: { collected: rows.length, ...stats },
      })
    } catch (err) {
      report.error = err instanceof SourceError ? err.message : 'unexpected'
      if (!(err instanceof SourceError)) console.error(`collect ${source.id}`, err)
      const parsed = parseErrorCode(report.error)
      if (parsed?.code === 'missing_credential' && parsed.detail && deps.store.missingKeyError)
        report.error = await deps.store.missingKeyError(source.workspace_id, parsed.detail)
      if (parsed?.code === 'invalid_credential' && parsed.detail) {
        await deps.store.markCredentialInvalid(source.workspace_id, parsed.detail as Provider)
      }
      await deps.store.finishRun(source.id, {
        at: now,
        error: report.error.slice(0, 500),
        stats: null,
      })
    }
    reports.push(report)
  }
  return reports
}
