<script lang="ts">
import type { SearchScope as Scope } from '@glimr/shared'

type Mode = 'keywords' | 'ai'
/** Kept for the session: back from an item, the search of the topic is still there. */
interface Memory {
  mode: Mode
  scope: Scope
  keywords: string
  description: string
}
const memories = new Map<string, Memory>()
</script>

<script setup lang="ts">
/**
 * Search of the news watch, in a drawer opened from the page head. Keywords (default):
 * searched in the board as the person types, on an index of the scope. AI: a description
 * in plain words, read by a job that ranks the matching items.
 */
import {
  AI_SEARCH_MAX_ITEMS,
  AI_SEARCH_QUERY_MAX,
  createKeywordIndex,
  SEARCH_SCOPES,
  type Provider,
  type SearchScope,
} from '@glimr/shared'
import { useQuery } from '@pinia/colada'
import {
  DialogClose,
  DialogContent,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  DialogTrigger,
  TabsContent,
  TabsList,
  TabsRoot,
  TabsTrigger,
} from 'reka-ui'
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api, type AiSearchResult } from '../lib/api'
import { describeError } from '../lib/errors'
import { useTopicKinds } from '../lib/kinds'
import Icon from './Icon.vue'
import KeyLink from './KeyLink.vue'

const props = defineProps<{ topicId: string }>()
const { t, d, locale } = useI18n()
const id = useId()
const { label: kindLabel } = useTopicKinds(() => props.topicId)

const MODES: readonly Mode[] = ['keywords', 'ai']

const remembered = memories.get(props.topicId)

const open = ref(false)
const mode = ref<Mode>(remembered?.mode ?? 'keywords')
const scope = ref<SearchScope>(remembered?.scope ?? 'all')
const keywords = ref(remembered?.keywords ?? '')
const description = ref(remembered?.description ?? '')
watch([mode, scope, keywords, description], () =>
  memories.set(props.topicId, {
    mode: mode.value,
    scope: scope.value,
    keywords: keywords.value,
    description: description.value,
  }),
)

// ---------------------------------------------------------------------------
// Keywords: the index of the scope, loaded once the drawer opens (under the 'items' key:
// a status change or a new item refreshes it).
// ---------------------------------------------------------------------------
const {
  data: indexItems,
  isPending: indexPending,
  error: indexError,
} = useQuery({
  key: () => ['items', props.topicId, 'search-index', scope.value],
  query: () => api.searchIndex(props.topicId, scope.value),
  enabled: () => open.value,
})

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}
const pathOf = (url: string) => {
  try {
    return new URL(url).pathname
  } catch {
    return ''
  }
}

const index = computed(() =>
  createKeywordIndex(
    (indexItems.value ?? []).map((item) => ({
      id: item.item_id,
      fields: [
        { text: item.title, weight: 3 },
        { text: `${hostOf(item.canonical_url)} ${pathOf(item.canonical_url)}`, weight: 1.5 },
        { text: item.kind ? kindLabel(item.kind) : '', weight: 1 },
        ...item.summaries.map((s) => ({ text: s.summary, weight: 1 })),
      ],
    })),
  ),
)
const byId = computed(() => new Map((indexItems.value ?? []).map((i) => [i.item_id, i])))

// Searched as the person types, a beat after the last key.
const typed = ref(keywords.value)
let typing: ReturnType<typeof setTimeout> | undefined
watch(keywords, (value) => {
  clearTimeout(typing)
  typing = setTimeout(() => (typed.value = value), 150)
})
const keywordHits = computed(() =>
  index.value.search(typed.value, 50).flatMap((hit) => {
    const item = byId.value.get(hit.id)
    return item ? [{ ...item, level: hit.level }] : []
  }),
)
const hasKeywords = computed(() => typed.value.trim().length > 0)

/** The summary in the interface language, else the other one: a glimpse of the item. */
function excerpt(summaries: { lang: string; summary: string }[]): string {
  const summary = (summaries.find((s) => s.lang === locale.value) ?? summaries[0])?.summary ?? ''
  return summary.length > 200 ? `${summary.slice(0, 200).trimEnd()}…` : summary
}

// ---------------------------------------------------------------------------
// AI: asked, then polled until the job has answered.
// ---------------------------------------------------------------------------
const aiStatus = ref<'idle' | 'pending' | 'done' | 'failed'>('idle')
const aiError = ref<{ text: string; provider?: Provider } | null>(null)
const aiResult = ref<AiSearchResult | null>(null)
let timer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => {
  clearTimeout(timer)
  clearTimeout(typing)
})

async function poll(searchId: string) {
  try {
    const result = await api.aiSearchResult(props.topicId, searchId)
    if (result.status === 'pending') {
      timer = setTimeout(() => void poll(searchId), 1500)
      return
    }
    aiStatus.value = result.status
    aiResult.value = result
    aiError.value = result.error ? describeError(result.error, t) : null
  } catch (err) {
    aiStatus.value = 'failed'
    aiError.value = describeError((err as Error).message, t)
  }
}

async function askAi() {
  clearTimeout(timer)
  aiResult.value = null
  if (description.value.trim().length < 3) {
    aiStatus.value = 'failed'
    aiError.value = { text: t('search.tooShort') }
    return
  }
  aiStatus.value = 'pending'
  aiError.value = null
  try {
    const created = await api.aiSearch(props.topicId, {
      query: description.value.trim(),
      scope: scope.value,
      ui_lang: locale.value === 'en' ? 'en' : 'fr',
    })
    void poll(created.id)
  } catch (err) {
    aiStatus.value = 'failed'
    aiError.value = describeError((err as Error).message, t)
  }
}
// Results of another scope would mislead: a new scope asks again.
watch(scope, () => {
  if (aiStatus.value === 'done') {
    aiStatus.value = 'idle'
    aiResult.value = null
  }
})

const keywordInput = ref<HTMLInputElement>()
const descriptionInput = ref<HTMLTextAreaElement>()
/** The drawer opens on the field of the current mode, not on its close button. */
function focusField(event: Event) {
  event.preventDefault()
  ;(mode.value === 'ai' ? descriptionInput.value : keywordInput.value)?.focus()
}

const date = (value: string | null) => (value ? d(new Date(value), { dateStyle: 'medium' }) : '')
/** The state of an item found, as the board's tabs name it: scheduled is a validated item with a slot. */
type State = 'new' | 'validated' | 'scheduled' | 'published' | 'rejected' | 'archived'
const stateOf = (hit: { status: string; scheduled: boolean }): State =>
  hit.status === 'validated' && hit.scheduled ? 'scheduled' : (hit.status as State)
const STATE_STYLE: Record<State, { tone?: string; icon: string }> = {
  new: { icon: 'inbox' },
  validated: { icon: 'check' },
  scheduled: { tone: 'accent', icon: 'clock' },
  published: { tone: 'success', icon: 'circle-check' },
  rejected: { tone: 'danger', icon: 'x' },
  archived: { icon: 'minus' },
}
</script>

<template>
  <DialogRoot v-model:open="open">
    <!-- Looks like a search field (it opens the search, its field focused): the first tool
         of the page, before adding a link. -->
    <DialogTrigger class="search-trigger" :aria-label="t('search.open')">
      <Icon name="search" :size="20" />
      <!-- The name in full where it fits, a word on a phone (the accessible name starts
           with it). -->
      <span class="search-trigger-text wide" aria-hidden="true">{{ t('search.open') }}</span>
      <span class="search-trigger-text narrow" aria-hidden="true">{{ t('search.short') }}</span>
    </DialogTrigger>
    <DialogPortal>
      <DialogOverlay class="dialog-overlay" />
      <DialogContent
        class="search-drawer"
        :aria-describedby="undefined"
        @open-auto-focus="focusField"
      >
        <div class="search-head">
          <DialogTitle class="dialog-title">{{ t('search.title') }}</DialogTitle>
          <DialogClose class="icon-button" :aria-label="t('search.close')">
            <Icon name="x" />
          </DialogClose>
        </div>

        <TabsRoot v-model="mode" activation-mode="manual" class="search-body">
          <div class="search-controls">
            <TabsList :aria-label="t('search.modes')" class="segmented">
              <TabsTrigger v-for="m in MODES" :key="m" :value="m" class="segment">
                <Icon v-if="m === 'ai'" name="sparkles" />
                {{ t(`search.${m}`) }}
              </TabsTrigger>
            </TabsList>
            <div class="scope">
              <label :for="`${id}-scope`">{{ t('search.scope') }}</label>
              <select :id="`${id}-scope`" v-model="scope" class="field">
                <option v-for="s in SEARCH_SCOPES" :key="s" :value="s">
                  {{ t(`search.scopes.${s}`) }}
                </option>
              </select>
            </div>
          </div>

          <TabsContent value="keywords" class="search-panel">
            <div class="form-row">
              <label :for="`${id}-keywords`">{{ t('search.keywordLabel') }}</label>
              <input
                :id="`${id}-keywords`"
                ref="keywordInput"
                v-model="keywords"
                class="field"
                type="search"
                autocomplete="off"
                spellcheck="false"
                :aria-describedby="`${id}-keywords-hint`"
                :aria-controls="`${id}-keyword-results`"
              />
              <p :id="`${id}-keywords-hint`" class="hint">{{ t('search.keywordHint') }}</p>
            </div>

            <p v-if="indexPending" role="status">{{ t('search.loading') }}</p>
            <p v-else-if="indexError" role="alert">
              {{ t('board.loadError', { message: indexError.message }) }}
            </p>
            <template v-else>
              <p class="visually-hidden" role="status">
                {{ hasKeywords ? t('search.count', keywordHits.length) : '' }}
              </p>
              <p v-if="!indexItems?.length" class="hint">{{ t('search.emptyScope') }}</p>
              <p v-else-if="hasKeywords && !keywordHits.length">{{ t('search.noResult') }}</p>
              <section
                v-show="keywordHits.length"
                :id="`${id}-keyword-results`"
                :aria-labelledby="`${id}-keyword-results-title`"
              >
                <h3 :id="`${id}-keyword-results-title`" class="results-title">
                  {{ t('search.results') }}
                  <span class="hint">({{ t('search.count', keywordHits.length) }})</span>
                </h3>
                <ul class="results">
                  <li v-for="hit in keywordHits" :key="hit.item_id" class="result">
                    <RouterLink
                      :to="{ name: 'item', params: { topicId, itemId: hit.item_id } }"
                      class="result-title"
                    >
                      {{ hit.title }}
                    </RouterLink>
                    <ul class="badges">
                      <li class="badge state" :data-tone="STATE_STYLE[stateOf(hit)].tone">
                        <Icon :name="STATE_STYLE[stateOf(hit)].icon" />
                        <span class="visually-hidden">{{ t('search.state') }}</span>
                        {{ t(`search.states.${stateOf(hit)}`) }}
                      </li>
                      <li v-if="hit.kind" class="badge" data-tone="accent">
                        {{ kindLabel(hit.kind) }}
                      </li>
                    </ul>
                    <!-- How it matched: quiet text, the state is the only coloured badge. -->
                    <p class="result-meta">
                      {{ t(`search.levels.${hit.level}`) }} · {{ hostOf(hit.canonical_url)
                      }}<template v-if="hit.date"> · {{ date(hit.date) }}</template>
                    </p>
                    <p v-if="hit.summaries.length" class="result-text">
                      {{ excerpt(hit.summaries) }}
                    </p>
                  </li>
                </ul>
              </section>
            </template>
          </TabsContent>

          <TabsContent value="ai" class="search-panel">
            <form class="ai-form" @submit.prevent="askAi">
              <div class="form-row">
                <label :for="`${id}-description`">{{ t('search.aiLabel') }}</label>
                <textarea
                  :id="`${id}-description`"
                  ref="descriptionInput"
                  v-model="description"
                  class="field"
                  rows="3"
                  :maxlength="AI_SEARCH_QUERY_MAX"
                  :aria-describedby="`${id}-description-hint`"
                  @keydown.enter.exact.prevent="askAi"
                ></textarea>
                <p :id="`${id}-description-hint`" class="hint">
                  {{ t('search.aiHint', { max: AI_SEARCH_MAX_ITEMS }) }}
                </p>
              </div>
              <div>
                <button
                  type="submit"
                  class="button"
                  data-variant="primary"
                  :disabled="aiStatus === 'pending'"
                >
                  <Icon name="sparkles" />
                  {{ aiStatus === 'pending' ? t('search.searching') : t('search.submit') }}
                </button>
              </div>
            </form>

            <p v-if="aiStatus === 'pending'" role="status">{{ t('search.searching') }}</p>
            <p
              v-else-if="aiStatus === 'failed' && aiError"
              class="notice notice-inline"
              data-tone="danger"
              role="alert"
            >
              <Icon name="alert-circle" />
              <span>
                {{ aiError.text }}
                <KeyLink v-if="aiError.provider" :provider="aiError.provider" />
              </span>
            </p>
            <template v-else-if="aiStatus === 'done' && aiResult">
              <p class="visually-hidden" role="status">
                {{ t('search.count', aiResult.items.length) }}
              </p>
              <p v-if="!aiResult.result?.searched">{{ t('search.emptyScope') }}</p>
              <p v-else-if="!aiResult.items.length">{{ t('search.noResult') }}</p>
              <p v-if="aiResult.result?.truncated" class="hint">
                {{ t('search.truncated', { max: AI_SEARCH_MAX_ITEMS }) }}
              </p>
              <section v-if="aiResult.items.length" :aria-labelledby="`${id}-ai-results-title`">
                <h3 :id="`${id}-ai-results-title`" class="results-title">
                  {{ t('search.results') }}
                  <span class="hint">({{ t('search.count', aiResult.items.length) }})</span>
                </h3>
                <ol class="results">
                  <li v-for="hit in aiResult.items" :key="hit.item_id" class="result">
                    <RouterLink
                      :to="{ name: 'item', params: { topicId, itemId: hit.item_id } }"
                      class="result-title"
                    >
                      {{ hit.title }}
                    </RouterLink>
                    <ul class="badges">
                      <li class="badge state" :data-tone="STATE_STYLE[stateOf(hit)].tone">
                        <Icon :name="STATE_STYLE[stateOf(hit)].icon" />
                        <span class="visually-hidden">{{ t('search.state') }}</span>
                        {{ t(`search.states.${stateOf(hit)}`) }}
                      </li>
                      <li v-if="hit.kind" class="badge" data-tone="accent">
                        {{ kindLabel(hit.kind) }}
                      </li>
                    </ul>
                    <p class="result-meta">
                      {{ hostOf(hit.canonical_url)
                      }}<template v-if="hit.date"> · {{ date(hit.date) }}</template>
                    </p>
                    <p class="result-text">{{ t('search.reason', { reason: hit.reason }) }}</p>
                  </li>
                </ol>
              </section>
            </template>
          </TabsContent>
        </TabsRoot>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
/* At the end of the page head. */
.search-trigger {
  display: inline-flex;
  flex: 1 1 10rem;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  max-width: 28rem;
  min-height: 2.75rem;
  padding: 0 var(--space-4);
  border: 1.5px solid var(--color-border);
  border-radius: var(--radius-pill);
  background: var(--color-surface);
  color: var(--color-text-muted);
  font: inherit;
  text-align: start;
  cursor: pointer;
}

.search-trigger:hover {
  border-color: var(--color-text);
  color: var(--color-text);
}

.search-trigger-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.search-trigger-text.wide {
  display: none;
}

@media (min-width: 40rem) {
  .search-trigger-text.wide {
    display: inline;
  }

  .search-trigger-text.narrow {
    display: none;
  }
}

.search-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.search-head .dialog-title {
  margin: 0;
}

.search-body {
  display: grid;
  gap: var(--space-5);
}

.search-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  justify-content: space-between;
  gap: var(--space-3) var(--space-5);
}

.segment {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

.scope {
  display: grid;
  gap: var(--space-1);
}

.search-panel,
.ai-form {
  display: grid;
  gap: var(--space-4);
}

.results-title {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-2);
  margin: 0 0 var(--space-3);
}

.results-title .hint {
  margin: 0;
  font-weight: 400;
}

.results {
  display: grid;
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}

.result {
  display: grid;
  gap: var(--space-2);
  padding: var(--space-4);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
}

.result-title {
  color: var(--color-text);
  font-weight: 700;
  overflow-wrap: anywhere;
}

.badges {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.state :deep(svg) {
  width: 0.875rem;
  height: 0.875rem;
}

.result-meta,
.result-text {
  margin: 0;
  font-size: 0.875rem;
}

.result-meta {
  color: var(--color-text-muted);
}
</style>

<style>
/* Teleported out of the component: not scoped. A panel from the end of the screen. */
.search-drawer {
  position: fixed;
  inset-block: 0;
  inset-inline-end: 0;
  z-index: 50;
  display: grid;
  align-content: start;
  gap: var(--space-5);
  width: min(38rem, 100vw);
  overflow-y: auto;
  padding: var(--space-6) var(--space-5) calc(var(--space-6) + env(safe-area-inset-bottom, 0px));
  background: var(--color-bg);
  color: var(--color-text);
  box-shadow: -10px 0 40px rgb(0 0 0 / 0.25);
}

@media (prefers-reduced-motion: no-preference) {
  .search-drawer[data-state='open'] {
    animation: search-drawer-in 220ms ease-out;
  }

  .search-drawer[data-state='closed'] {
    animation: search-drawer-in 160ms ease-in reverse;
  }
}

@keyframes search-drawer-in {
  from {
    transform: translateX(100%);
  }
}

:dir(rtl) .search-drawer {
  box-shadow: 10px 0 40px rgb(0 0 0 / 0.25);
}

@media (forced-colors: active) {
  .search-drawer {
    border-inline-start: 2px solid CanvasText;
  }
}
</style>
