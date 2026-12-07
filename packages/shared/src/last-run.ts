import type { ItemTopicStatus, SourceRunStats } from './domain'

/**
 * Report of a tool's last collection (news watch or conversations), derived from the real
 * state: the sources (run asked, run done, stats, error) and the items this run linked to
 * the topic (triaged or not, kept or archived). Nothing is stored for it, so it cannot
 * drift from what the lists show.
 *
 * Stages: `collecting` while a source asked to run has not run yet, `sorting` while the AI
 * has items of the run to triage, `done` after. A run that left items untriaged for a few
 * minutes (no AI key, AI unavailable) is reported `done` with those items `waiting`.
 */
export type LastRunStage = 'none' | 'collecting' | 'sorting' | 'done'

export interface LastRunSource {
  id: string
  label: string
  active: boolean
  run_requested_at: string | null
  last_run_at: string | null
  last_error: string | null
  last_run_stats: SourceRunStats | null
}

export interface LastRunItem {
  status: ItemTopicStatus
  relevance_score: number | null
  triage_error: string | null
}

export interface LastRun {
  stage: LastRunStage
  started_at: string | null
  finished_at: string | null
  /** Found by the searches or feeds, before deduplication. */
  found: number
  /** Already in this topic: not shown again. */
  known: number
  /** New to the topic (or back after a while). */
  added: number
  /** Triaged and above the threshold: in the list to sort. */
  kept: number
  /** Triaged and below the threshold: archived, still searchable. */
  archived: number
  /** Not triaged yet (no AI key, AI busy). */
  waiting: number
  /** The AI could not triage them. */
  failed: number
  best_score: number | null
  /** Sources of the run that failed, with their error code. */
  errors: { id: string; label: string; error: string }[]
}

/** Sources run within this time of the latest belong to the same collection. */
export const RUN_BATCH_MS = 15 * 60 * 1000
/** After this, items still untriaged are no longer "being sorted": they wait. */
export const SORTING_GRACE_MS = 3 * 60 * 1000

const time = (value: string | null) => (value ? Date.parse(value) : Number.NaN)

/** A run asked and not done yet. */
export function runPending(source: Pick<LastRunSource, 'run_requested_at' | 'last_run_at'>) {
  if (!source.run_requested_at) return false
  return !source.last_run_at || time(source.run_requested_at) > time(source.last_run_at)
}

/**
 * The sources of the last collection and when it started: the items linked since then
 * are the ones it brought. `null` before any run.
 */
export function lastRunBatch(sources: LastRunSource[]) {
  const pending = sources.filter((s) => s.active && runPending(s))
  const runs = sources.filter((s) => s.last_run_at).map((s) => time(s.last_run_at))
  const latest = runs.length ? Math.max(...runs) : null
  const done =
    latest === null ? [] : sources.filter((s) => latest - time(s.last_run_at) <= RUN_BATCH_MS)
  // A new run asked after the last one replaces it: only the pending sources count.
  const asked = pending.map((s) => time(s.run_requested_at))
  const batch =
    pending.length && (latest === null || Math.min(...asked) > latest)
      ? pending
      : [...new Set([...done, ...pending])]
  if (!batch.length) return null
  const starts = batch.map((s) => {
    const asked = time(s.run_requested_at)
    const ran = time(s.last_run_at)
    // Asked then served: the run started when it was asked; otherwise when it ran.
    if (!Number.isNaN(asked) && (runPending(s) || asked <= ran)) return asked
    return ran
  })
  return { sources: batch, startedAt: new Date(Math.min(...starts)).toISOString() }
}

export function summarizeLastRun(
  sources: LastRunSource[],
  items: LastRunItem[],
  now: number = Date.now(),
): LastRun {
  const batch = lastRunBatch(sources)
  const empty: LastRun = {
    stage: 'none',
    started_at: null,
    finished_at: null,
    found: 0,
    known: 0,
    added: 0,
    kept: 0,
    archived: 0,
    waiting: 0,
    failed: 0,
    best_score: null,
    errors: [],
  }
  if (!batch) return empty
  const collecting = batch.sources.some(runPending)
  const finished = collecting
    ? null
    : Math.max(...batch.sources.map((s) => time(s.last_run_at)).filter((t) => !Number.isNaN(t)))
  const report: LastRun = { ...empty, started_at: batch.startedAt }
  if (finished !== null && Number.isFinite(finished))
    report.finished_at = new Date(finished).toISOString()
  for (const source of batch.sources) {
    if (runPending(source)) continue
    const stats = source.last_run_stats
    if (stats) {
      report.found += stats.collected
      report.known += stats.known + stats.duplicates
      report.added += stats.linked + stats.reopened
    }
    if (source.last_error)
      report.errors.push({ id: source.id, label: source.label, error: source.last_error })
  }
  for (const item of items) {
    if (item.relevance_score === null) {
      if (item.triage_error) report.failed++
      else report.waiting++
      continue
    }
    report.best_score = Math.max(report.best_score ?? 0, item.relevance_score)
    if (item.status === 'archived') report.archived++
    else report.kept++
  }
  if (collecting) report.stage = 'collecting'
  else if (report.waiting && finished !== null && now - finished < SORTING_GRACE_MS)
    report.stage = 'sorting'
  else report.stage = 'done'
  return report
}
