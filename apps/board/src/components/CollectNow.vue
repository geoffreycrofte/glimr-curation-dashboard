<script setup lang="ts">
/**
 * A tool's collection (news watch, conversations), above its lists: start one now, watch
 * it run (the sources are read, then the AI sorts what came), then read what it brought.
 * The report comes from the API (sources and items of the run), so it survives a reload
 * and says where items went: to sort, archived under the threshold, waiting for the AI.
 * One collection at a time: the button waits while one runs, wherever it was started.
 */
import type { LastRun, Source, TopicModule } from '@glimr/shared'
import { collectCooldownLeft, runPending } from '@glimr/shared'
import { useQuery, useQueryCache } from '@pinia/colada'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { settingsLocation } from '../lib/settings-scope'
import { useTopicSummary } from '../lib/topic-summary'
import Icon from './Icon.vue'
import SearchScene from './SearchScene.vue'

const props = defineProps<{
  topicId: string
  module: Extract<TopicModule, 'curation' | 'engagement'>
}>()
const emit = defineEmits<{ announce: [message: string] }>()
const { t, locale } = useI18n()
const queryCache = useQueryCache()
const { topic } = useTopicSummary(() => props.topicId)

const { data: sources, isPending } = useQuery({
  key: () => ['sources', props.topicId, props.module],
  query: () => api.sources(props.topicId, props.module),
})
const active = computed(() => (sources.value ?? []).filter((s: Source) => s.active))
const { data: run, refetch } = useQuery({
  key: () => ['last-run', props.topicId, props.module],
  query: () => api.lastRun(props.topicId, props.module),
})

const sourcesLink = computed(() =>
  settingsLocation(props.topicId, props.module === 'curation' ? 'sources' : 'searches'),
)
const thresholdLink = computed(() =>
  settingsLocation(props.topicId, props.module === 'curation' ? 'triage' : 'conversations'),
)
const archivedLink = computed(() => ({
  name: props.module === 'curation' ? 'board' : 'engagement',
  params: { topicId: props.topicId },
  query: { status: 'archived' },
}))
const paused = computed(() => topic.value?.active === false)
const threshold = computed(() =>
  props.module === 'curation'
    ? topic.value?.config.ai.relevance_threshold
    : topic.value?.config.engagement.threshold,
)

const starting = ref(false)
const stage = computed<'search' | 'sort' | null>(() => {
  if (starting.value || run.value?.stage === 'collecting') return 'search'
  if (run.value?.stage === 'sorting') return 'sort'
  // Asked from elsewhere (a source's "collect now"): already running.
  if (active.value.some(runPending)) return 'search'
  return null
})
const running = computed(() => stage.value !== null)

// While it runs, the report is read again every few seconds; once done, the lists too.
const POLL_MS = 2500
let poller: ReturnType<typeof setInterval> | undefined
watch(
  running,
  (now, before) => {
    clearInterval(poller)
    poller = undefined
    if (now) {
      poller = setInterval(() => {
        void refetch()
        void queryCache.invalidateQueries({ key: ['sources', props.topicId, props.module] })
      }, POLL_MS)
    } else if (before) {
      const key = props.module === 'curation' ? 'items' : 'conversations'
      void queryCache.invalidateQueries({ key: [key, props.topicId] })
      if (run.value) emit('announce', summary(run.value))
    }
  },
  { immediate: true },
)
onBeforeUnmount(() => clearInterval(poller))

const failedToStart = ref(false)
/** Every source was asked a moment ago: minutes before the next try (web searches cost). */
const cooldown = ref(0)
async function start() {
  if (running.value || !active.value.length) return
  failedToStart.value = false
  cooldown.value = 0
  // Sources asked a moment ago wait; the others run.
  const ready = active.value.filter((s) => collectCooldownLeft(s) === 0)
  if (!ready.length) {
    cooldown.value = Math.min(...active.value.map((s) => collectCooldownLeft(s)))
    emit('announce', t('errors.collect_cooldown', { detail: cooldown.value }))
    return
  }
  starting.value = true
  try {
    const results = await Promise.allSettled(ready.map((s) => api.collectNow(props.topicId, s.id)))
    if (results.every((r) => r.status === 'rejected')) throw new Error('collect_failed')
    emit('announce', t(`collect.stage.search.${props.module}`))
    await Promise.all([
      refetch(),
      queryCache.invalidateQueries({ key: ['sources', props.topicId, props.module] }),
    ])
  } catch {
    failedToStart.value = true
    emit('announce', t('collect.failedToStart'))
  } finally {
    starting.value = false
  }
}

/** "5 minutes ago", in the interface language. */
function ago(iso: string): string {
  const seconds = Math.round((Date.parse(iso) - Date.now()) / 1000)
  const format = new Intl.RelativeTimeFormat(locale.value, { numeric: 'auto' })
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['day', 86_400],
    ['hour', 3_600],
    ['minute', 60],
  ]
  for (const [unit, size] of units)
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit)
  return format.format(0, 'minute')
}

const m = computed(() => props.module)
/** One sentence for the live region: what the run brought, and where it went. */
function summary(r: LastRun): string {
  const parts = [t(`collect.report.found.${m.value}`, { found: r.found, added: r.added }, r.added)]
  if (r.kept) parts.push(t(`collect.report.kept.${m.value}`, { count: r.kept }, r.kept))
  if (r.archived)
    parts.push(
      t(
        `collect.report.archivedUnder.${m.value}`,
        { count: r.archived, threshold: threshold.value, best: r.best_score ?? 0 },
        r.archived,
      ),
    )
  return parts.join(' ')
}
</script>

<template>
  <section class="collect" :aria-label="t(`collect.label.${module}`)">
    <p v-if="isPending">{{ t('board.loading') }}</p>
    <template v-else-if="paused">
      <p>{{ t('collect.paused') }}</p>
      <RouterLink class="button" data-size="small" :to="{ name: 'overview', params: { topicId } }">
        <Icon name="player-play" :size="16" />
        {{ t('collect.toOverview') }}
      </RouterLink>
    </template>
    <template v-else-if="!active.length">
      <p>{{ t(`collect.noSources.${module}`) }}</p>
      <RouterLink class="button" data-size="small" :to="sourcesLink">
        <Icon name="plus" :size="16" />
        {{ t(`collect.addSources.${module}`) }}
      </RouterLink>
    </template>

    <!-- Running: the picture of the stage, and the stage in words. -->
    <div v-else-if="stage" class="running">
      <SearchScene :stage="stage" />
      <div class="running-text">
        <p class="stage">{{ t(`collect.stage.${stage}.${module}`) }}</p>
        <p class="hint">{{ t('collect.stageHint') }}</p>
      </div>
    </div>

    <template v-else>
      <div v-if="run && run.stage === 'done' && run.finished_at" class="report">
        <p class="report-title">
          {{ t(`collect.report.title.${module}`, { when: ago(run.finished_at) }) }}
        </p>
        <p>
          {{
            t(`collect.report.found.${module}`, { found: run.found, added: run.added }, run.added)
          }}
          <template v-if="!run.added">{{ t(`collect.report.nothingNew.${module}`) }}</template>
        </p>
        <ul class="outcomes">
          <li v-if="run.kept">
            <Icon name="list-check" :size="16" />
            {{ t(`collect.report.kept.${module}`, { count: run.kept }, run.kept) }}
          </li>
          <li v-if="run.archived">
            <Icon name="inbox" :size="16" />
            <span>
              {{
                t(
                  `collect.report.archivedUnder.${module}`,
                  { count: run.archived, threshold, best: run.best_score ?? 0 },
                  run.archived,
                )
              }}
              <RouterLink :to="archivedLink">{{
                t(`collect.report.seeArchived.${module}`)
              }}</RouterLink>
              ·
              <RouterLink :to="thresholdLink">{{ t('collect.report.adjust') }}</RouterLink>
            </span>
          </li>
          <li v-if="run.waiting">
            <Icon name="clock" :size="16" />
            <span>
              {{ t(`collect.report.waiting.${module}`, { count: run.waiting }, run.waiting) }}
              <RouterLink to="/connections">{{ t('collect.report.checkKey') }}</RouterLink>
            </span>
          </li>
          <li v-if="run.failed" data-tone="danger">
            <Icon name="alert-circle" :size="16" />
            {{ t(`collect.report.failed.${module}`, { count: run.failed }, run.failed) }}
          </li>
          <li v-for="e in run.errors" :key="e.id" data-tone="danger">
            <Icon name="alert-circle" :size="16" />
            {{
              t('collect.report.sourceError', {
                label: e.label,
                error: describeError(e.error, t).text,
              })
            }}
          </li>
        </ul>
      </div>
      <p v-else>{{ t(`collect.empty.${module}`) }}</p>
      <div class="actions">
        <button type="button" class="button" data-variant="primary" @click="start">
          <Icon name="refresh" :size="16" />
          {{ t(`collect.run.${module}`) }}
        </button>
        <RouterLink :to="sourcesLink">{{ t(`collect.manageSources.${module}`) }}</RouterLink>
      </div>
      <p v-if="failedToStart" class="error">{{ t('collect.failedToStart') }}</p>
      <p v-else-if="cooldown" class="hint">
        {{ t('errors.collect_cooldown', { detail: cooldown }) }}
      </p>
    </template>
  </section>
</template>

<style scoped>
.collect {
  display: grid;
  justify-items: start;
  gap: var(--space-3);
  margin-bottom: var(--space-5);
  padding: var(--space-4) var(--space-5);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
}

.collect p {
  margin: 0;
}

.running {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-4) var(--space-5);
}

.running-text {
  display: grid;
  gap: var(--space-1);
  min-width: min(16rem, 100%);
  flex: 1;
}

.stage {
  font-weight: 700;
}

.report {
  display: grid;
  gap: var(--space-2);
}

.report-title {
  font-weight: 700;
}

.outcomes {
  display: grid;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.outcomes li {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
}

.outcomes :deep(svg) {
  flex: none;
  align-self: flex-start;
  margin-top: 0.2em;
}

.outcomes [data-tone='danger'] {
  color: var(--color-danger);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3) var(--space-5);
}
</style>
