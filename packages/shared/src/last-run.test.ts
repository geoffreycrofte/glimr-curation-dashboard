import { describe, expect, it } from 'vitest'
import { lastRunBatch, summarizeLastRun, type LastRunSource } from './last-run'

const stats = (collected: number, known: number, linked: number) => ({
  collected,
  known,
  linked,
  new_items: linked,
  duplicates: 0,
  reopened: 0,
})
const source = (over: Partial<LastRunSource>): LastRunSource => ({
  id: 's1',
  label: 'Bluesky',
  active: true,
  run_requested_at: null,
  last_run_at: null,
  last_error: null,
  last_run_stats: null,
  ...over,
})
const at = (min: number) => new Date(Date.UTC(2026, 11, 7, 12, min)).toISOString()
const now = Date.parse(at(10))

describe('last run', () => {
  it('is none before any run', () => {
    expect(summarizeLastRun([source({})], [], now).stage).toBe('none')
  })

  it('is collecting while a source asked to run has not run', () => {
    const run = summarizeLastRun(
      [
        source({ run_requested_at: at(9) }),
        source({ id: 's2', run_requested_at: at(9), last_run_at: at(9.1) }),
      ],
      [],
      now,
    )
    expect(run.stage).toBe('collecting')
    expect(run.started_at).toBe(at(9))
  })

  it('reports a run where the AI archived everything', () => {
    const run = summarizeLastRun(
      [
        source({ run_requested_at: at(1), last_run_at: at(1.2), last_run_stats: stats(7, 4, 3) }),
        source({
          id: 's2',
          run_requested_at: at(1),
          last_run_at: at(1.1),
          last_run_stats: stats(2, 2, 0),
        }),
      ],
      [
        { status: 'archived', relevance_score: 35, triage_error: null },
        { status: 'archived', relevance_score: 18, triage_error: null },
        { status: 'archived', relevance_score: 25, triage_error: null },
      ],
      now,
    )
    expect(run).toMatchObject({
      stage: 'done',
      found: 9,
      known: 6,
      added: 3,
      kept: 0,
      archived: 3,
      best_score: 35,
    })
  })

  it('is sorting for a few minutes, then reports what still waits', () => {
    const sources = [
      source({ run_requested_at: at(8), last_run_at: at(9), last_run_stats: stats(1, 0, 1) }),
    ]
    const items = [{ status: 'new' as const, relevance_score: null, triage_error: null }]
    expect(summarizeLastRun(sources, items, now).stage).toBe('sorting')
    const later = summarizeLastRun(sources, items, now + 10 * 60_000)
    expect(later).toMatchObject({ stage: 'done', waiting: 1 })
  })

  it('names the sources that failed', () => {
    const run = summarizeLastRun(
      [source({ last_run_at: at(2), last_error: 'provider_error:bluesky' })],
      [],
      now,
    )
    expect(run.errors).toEqual([{ id: 's1', label: 'Bluesky', error: 'provider_error:bluesky' }])
  })

  it('starts a new run at the new request, without the old one', () => {
    const batch = lastRunBatch([
      source({ last_run_at: at(1) }),
      source({ id: 's2', run_requested_at: at(9), last_run_at: at(1) }),
    ])
    expect(batch?.sources.map((s) => s.id)).toEqual(['s2'])
    expect(batch?.startedAt).toBe(at(9))
  })
})
