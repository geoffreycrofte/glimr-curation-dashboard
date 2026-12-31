<script setup lang="ts">
import type { BoardItem, ItemTopicStatus } from '@glimr/shared'
import { canTransition, siteOf } from '@glimr/shared'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuRoot,
  DropdownMenuTrigger,
  PopoverAnchor,
  PopoverClose,
  PopoverContent,
  PopoverPortal,
  PopoverRoot,
  PopoverTrigger,
} from 'reka-ui'
import { useQuery, useQueryCache } from '@pinia/colada'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { api } from '../lib/api'
import { startComposition } from '../lib/compose-start'
import { describeError } from '../lib/errors'
import { toast } from '../lib/toast'
import { useTopicKinds } from '../lib/kinds'
import { useNextSlot } from '../lib/next-slot'
import { useSaveNote } from '../lib/item-note'
import Icon from './Icon.vue'
import NoteField from './NoteField.vue'
import PublishDrawer, { type PublishWhen } from './PublishDrawer.vue'

const props = defineProps<{ item: BoardItem; busy: boolean }>()
const emit = defineEmits<{
  /** `note`: the validating person's note (validation only, topic setting). */
  setStatus: [status: ItemTopicStatus, note?: string | null]
  excludeSite: [domain: string]
}>()
const { t, d } = useI18n()

const { label: kindLabel } = useTopicKinds(() => props.item.topic_id)
const headingId = computed(() => `item-${props.item.item_id}`)
/** Site of the item, offered for exclusion from the "Reject" menu. */
const site = computed(() => siteOf(props.item.canonical_url))
/** Visual level of the score tile; the score itself is also given as text. */
const level = computed(() => {
  const score = props.item.relevance_score
  if (score === null) return 'pending'
  if (score >= 80) return 'high'
  if (score >= 50) return 'mid'
  return 'low'
})
const draftTone = computed(() =>
  props.item.draft_status === 'ready'
    ? 'success'
    : props.item.draft_status === 'failed'
      ? 'danger'
      : 'accent',
)
// "…": what else to do with the item, Création first (only when the topic uses it).
const router = useRouter()
const { data: topic } = useQuery({
  key: () => ['topic', props.item.topic_id],
  query: () => api.topic(props.item.topic_id),
})
const canCompose = computed(
  () =>
    !!topic.value?.config.modules.compose &&
    (props.item.status === 'new' || props.item.status === 'validated'),
)
// Validate with a note (topic setting): a small form beside the "Validate" button.
const notesOn = computed(() => !!topic.value?.config.ai.item_notes)
const note = ref('')
function validateWithNote() {
  emit('setStatus', 'validated', note.value.trim() || null)
}
// The note of a validated item, added or changed afterwards from the "…" menu.
const canNote = computed(
  () => notesOn.value && (props.item.status === 'validated' || props.item.status === 'published'),
)
const noteOpen = ref(false)
const noteText = ref('')
watch(noteOpen, (open) => {
  if (open) noteText.value = props.item.note ?? ''
})
const noteChanged = computed(() => noteText.value.trim() !== (props.item.note ?? '').trim())
const {
  save: saveNote,
  saving: savingNote,
  error: noteError,
} = useSaveNote(
  () => props.item.topic_id,
  () => props.item.item_id,
)
async function submitNote(redraft: boolean) {
  if (await saveNote(noteText.value, props.item.note ?? null, redraft)) noteOpen.value = false
}
/** From the menu: the note opens once the menu has closed, the focus going to the note
 * rather than back to the "…" button (which would close it at once). */
let noteAsked = false
function openNote() {
  noteAsked = true
}
function onMenuClosed(event: Event) {
  if (!noteAsked) return
  noteAsked = false
  event.preventDefault()
  noteOpen.value = true
}
const starting = ref(false)
async function createFrom() {
  starting.value = true
  try {
    await startComposition(router, props.item.topic_id, {
      title: props.item.title,
      url: props.item.canonical_url,
    })
  } catch (err) {
    toast(describeError((err as Error).message, t).text)
  } finally {
    starting.value = false
  }
}
// "…" of a validated item, its posts drafted: schedule or publish now, after a drawer.
const canPublish = computed(
  () =>
    props.item.status === 'validated' &&
    props.item.draft_status === 'ready' &&
    !props.item.publish_at &&
    (topic.value?.config.channels.length ?? 0) > 0,
)
const { phrase: nextSlot } = useNextSlot(
  () => props.item.topic_id,
  () => props.item.publish_at,
)
const drawerOpen = ref(false)
const drawerAction = ref<PublishWhen | null>(null)
function askPublish(when: PublishWhen) {
  drawerAction.value = when
  drawerOpen.value = true
}
const queryCache = useQueryCache()
const publishing = ref(false)
async function publish(when: PublishWhen) {
  publishing.value = true
  try {
    const result = await api.schedule(props.item.topic_id, props.item.item_id, when)
    toast(
      when === 'now'
        ? t('diffusion.publishing')
        : t('diffusion.scheduled', {
            date: d(new Date(result.publish_at), {
              dateStyle: 'full',
              timeStyle: 'short',
              timeZone: topic.value?.config.schedule.timezone,
            }),
          }),
    )
    await queryCache.invalidateQueries({ key: ['queue', props.item.topic_id] })
    await queryCache.invalidateQueries({ key: ['items', props.item.topic_id] })
  } catch (err) {
    const message = (err as Error).message
    toast(describeError(message, t).text)
    // A post too long: open the item at that post, to shorten it.
    const post = /^post_too_long:(.+)$/.exec(message)?.[1]
    if (post)
      void router.push({
        name: 'item',
        params: { topicId: props.item.topic_id, itemId: props.item.item_id },
        query: { post },
      })
  } finally {
    publishing.value = false
  }
}

function seriesFrom() {
  void router.push({
    name: 'series',
    params: { topicId: props.item.topic_id, seriesId: 'new' },
    query: { subject: props.item.title.slice(0, 300), notes: props.item.canonical_url },
  })
}

const actions = computed(() =>
  (
    [
      { to: 'validated', label: 'action.validate', variant: 'primary' },
      { to: 'rejected', label: 'action.reject', variant: undefined },
      { to: 'new', label: 'action.restore', variant: undefined },
    ] as const
  ).filter((a) => canTransition(props.item.status, a.to)),
)
</script>

<template>
  <article
    class="card item"
    :aria-labelledby="headingId"
    tabindex="-1"
    :data-item-id="item.item_id"
  >
    <div class="score" :data-level="level" aria-hidden="true">
      <span class="score-value">{{ item.relevance_score ?? '…' }}</span>
      <span class="score-unit">{{ item.relevance_score === null ? 'IA' : '/100' }}</span>
    </div>

    <div class="body">
      <ul class="badges">
        <li v-if="item.kind" class="badge" data-tone="accent">{{ kindLabel(item.kind) }}</li>
        <li v-if="item.origin === 'manual'" class="badge">{{ t('board.manual') }}</li>
        <li v-if="item.is_commercial" class="badge" data-dot>
          {{ t('board.commercial') }}
        </li>
        <!-- Where the drafting stands: the next step of a validated item. -->
        <li v-if="item.draft_status !== 'none'" class="badge" data-dot :data-tone="draftTone">
          {{ t(`draft.status.${item.draft_status}`) }}
        </li>
      </ul>

      <!-- The title leads to the item page (summaries, posts, diffusion); the site, to the source. -->
      <h2 :id="headingId" class="title">
        <RouterLink
          :to="{ name: 'item', params: { topicId: item.topic_id, itemId: item.item_id } }"
          :lang="item.source_lang ?? undefined"
        >
          {{ item.title }}
        </RouterLink>
      </h2>

      <p v-if="item.triage_reason" class="reason">
        {{ t('board.reason', { reason: item.triage_reason }) }}
      </p>
      <p v-if="item.note && canNote" class="item-note">
        <strong>{{ t('itemNote.cardLabel') }}</strong> {{ item.note }}
      </p>
      <!-- Found at triage: the same news from another site. The person decides. -->
      <p v-if="item.same_story" class="same-story">
        <Icon name="stack" :size="18" class="same-story-icon" />
        <span
          ><strong>{{ t('board.sameStory') }}</strong>
          <RouterLink
            :to="{
              name: 'item',
              params: { topicId: item.topic_id, itemId: item.same_story.item_id },
            }"
            >{{ t('board.sameStoryTitle', { title: item.same_story.title }) }}</RouterLink
          ></span
        >
      </p>

      <div class="footer">
        <ul class="meta">
          <!-- Shown by the score tile; kept here as text for assistive technologies. -->
          <li :class="{ 'visually-hidden': item.relevance_score !== null }">
            {{
              item.relevance_score === null
                ? t('board.triagePending')
                : t('board.relevance', { score: item.relevance_score })
            }}
          </li>
          <li>
            {{
              t('board.discovered', {
                date: d(new Date(item.discovered_at), { dateStyle: 'medium' }),
              })
            }}
          </li>
          <li v-if="site" class="site">
            <a
              :href="item.canonical_url"
              target="_blank"
              rel="noopener noreferrer"
              :aria-label="t('board.sourceLabel', { site, title: item.title })"
            >
              {{ site }}
              <Icon name="external-link" :size="14" />
            </a>
          </li>
          <li v-if="item.publish_at && Date.parse(item.publish_at) > Date.now()">
            {{
              t('board.scheduledFor', {
                date: d(new Date(item.publish_at), { dateStyle: 'medium', timeStyle: 'short' }),
              })
            }}
          </li>
          <li v-if="item.draft_error" class="error">
            {{
              t('draft.statusWithError', {
                status: t(`draft.status.${item.draft_status}`),
                error: describeError(item.draft_error, t).text,
              })
            }}
          </li>
        </ul>

        <div
          v-if="actions.length"
          class="actions"
          role="group"
          :aria-label="t('board.actions', { title: item.title })"
        >
          <template v-for="action in actions" :key="action.to">
            <!-- Reject: this item only, or the whole site from now on. -->
            <DropdownMenuRoot v-if="action.to === 'rejected' && site">
              <DropdownMenuTrigger as-child>
                <button type="button" class="button" data-size="small" :disabled="busy">
                  {{ t(action.label) }}
                  <svg
                    class="chevron"
                    viewBox="0 0 16 16"
                    width="14"
                    height="14"
                    aria-hidden="true"
                  >
                    <path
                      d="M3.5 6l4.5 4.5L12.5 6"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                    />
                  </svg>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuPortal>
                <DropdownMenuContent class="menu" align="start" :side-offset="6">
                  <DropdownMenuItem class="menu-item" @select="emit('setStatus', 'rejected')">
                    {{ t('reject.justThis') }}
                  </DropdownMenuItem>
                  <DropdownMenuItem class="menu-item" @select="emit('excludeSite', site)">
                    <span>{{ t('reject.site') }}</span>
                    <span class="menu-hint">{{ t('reject.siteHint', { site }) }}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenuPortal>
            </DropdownMenuRoot>
            <button
              v-else
              type="button"
              class="button"
              data-size="small"
              :data-variant="action.variant"
              :disabled="busy"
              @click="emit('setStatus', action.to)"
            >
              {{ t(action.label) }}
            </button>
            <PopoverRoot v-if="action.to === 'validated' && notesOn">
              <PopoverTrigger
                class="icon-button note-trigger"
                data-size="small"
                :disabled="busy"
                :aria-label="t('itemNote.cardTrigger', { title: item.title })"
              >
                <Icon name="pencil" :size="16" />
              </PopoverTrigger>
              <PopoverPortal>
                <PopoverContent
                  class="note-popover"
                  side="bottom"
                  align="start"
                  :side-offset="6"
                  :collision-padding="16"
                >
                  <form class="note-popover-form" @submit.prevent="validateWithNote">
                    <NoteField v-model="note" />
                    <div class="note-popover-actions">
                      <PopoverClose as-child>
                        <button
                          type="submit"
                          class="button"
                          data-variant="primary"
                          data-size="small"
                        >
                          {{ t('itemNote.validate') }}
                        </button>
                      </PopoverClose>
                      <PopoverClose class="button" data-size="small">
                        {{ t('common.cancel') }}
                      </PopoverClose>
                    </div>
                  </form>
                </PopoverContent>
              </PopoverPortal>
            </PopoverRoot>
          </template>
          <!-- More: publish a validated item, start a post or a series in Création from it. -->
          <PopoverRoot v-model:open="noteOpen">
            <PopoverAnchor v-if="canCompose || canPublish || canNote" as="div" class="more-anchor">
              <DropdownMenuRoot>
                <DropdownMenuTrigger as-child>
                  <button
                    type="button"
                    class="icon-button more"
                    data-size="small"
                    :disabled="busy || starting || publishing || savingNote"
                    :aria-label="t('itemMenu.label', { title: item.title })"
                  >
                    <Icon name="more" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuPortal>
                  <DropdownMenuContent
                    class="menu"
                    align="end"
                    :side-offset="6"
                    @close-auto-focus="onMenuClosed"
                  >
                    <DropdownMenuItem v-if="canNote" class="menu-item" @select="openNote()">
                      {{ item.note ? t('itemNote.edit') : t('itemNote.add') }}
                    </DropdownMenuItem>
                    <template v-if="canPublish">
                      <DropdownMenuItem class="menu-item" @select="askPublish('next_slot')">
                        {{ t('itemMenu.schedule') }}
                      </DropdownMenuItem>
                      <DropdownMenuItem class="menu-item" @select="askPublish('now')">
                        {{ t('itemMenu.publishNow') }}
                      </DropdownMenuItem>
                    </template>
                    <template v-if="canCompose">
                      <DropdownMenuItem class="menu-item" @select="createFrom()">
                        {{ t('itemMenu.create') }}
                      </DropdownMenuItem>
                      <DropdownMenuItem class="menu-item" @select="seriesFrom()">
                        {{ t('itemMenu.series') }}
                      </DropdownMenuItem>
                    </template>
                  </DropdownMenuContent>
                </DropdownMenuPortal>
              </DropdownMenuRoot>
            </PopoverAnchor>
            <PopoverPortal>
              <PopoverContent
                class="note-popover"
                side="bottom"
                align="end"
                :side-offset="6"
                :collision-padding="16"
                :aria-label="t('itemNote.title')"
              >
                <form class="note-popover-form" @submit.prevent="submitNote(true)">
                  <NoteField v-model="noteText" />
                  <p v-if="noteError" class="error" role="alert">{{ noteError }}</p>
                  <div class="note-popover-actions">
                    <button
                      type="submit"
                      class="button"
                      data-variant="primary"
                      data-size="small"
                      :disabled="savingNote || item.draft_status === 'pending'"
                    >
                      {{ t('itemNote.saveRedraft') }}
                    </button>
                    <button
                      type="button"
                      class="button"
                      data-size="small"
                      :disabled="savingNote || !noteChanged"
                      @click="submitNote(false)"
                    >
                      {{ t('itemNote.save') }}
                    </button>
                    <PopoverClose class="button" data-variant="ghost" data-size="small">
                      {{ t('common.cancel') }}
                    </PopoverClose>
                  </div>
                  <p class="hint">{{ t('itemNote.redraftHint') }}</p>
                </form>
              </PopoverContent>
            </PopoverPortal>
          </PopoverRoot>
          <PublishDrawer
            v-if="canPublish"
            v-model:open="drawerOpen"
            :action="drawerAction"
            :slot-label="nextSlot"
            @confirm="publish"
          />
        </div>
      </div>
    </div>
  </article>
</template>

<style scoped>
/* A publication: the gold edge of its content type, as in Création and Conversations. */
.item {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: var(--space-2) var(--space-5);
  padding: var(--space-4) var(--space-5);
  border-inline-start: 4px solid var(--color-kind-publication);
}

.item:focus-visible {
  outline-offset: 3px;
}

/* Score tile */
.score {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: 4rem;
  height: 4rem;
  border-radius: var(--radius-lg);
  background: var(--color-surface-2);
  color: var(--color-text);
}

.score-value {
  font-family: var(--font-display);
  font-size: 1.5rem;
  font-weight: 800;
  line-height: 1;
}

.score-unit {
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--color-text-muted);
}

.score[data-level='high'] {
  background: var(--color-accent-fill);
  color: var(--color-on-accent);
}

.score[data-level='high'] .score-unit {
  color: var(--color-on-accent);
}

.score[data-level='mid'] {
  background: var(--color-accent-soft);
}

.score[data-level='pending'] {
  border: 1.5px dashed var(--color-border);
  background: transparent;
}

/* Content */
.body {
  display: grid;
  gap: var(--space-2);
  min-width: 0;
}

.badges,
.meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.title {
  margin: 0;
  font-size: 1.1875rem;
  line-height: 1.3;
}

/* The validating person's note: their own words, in a quiet quote. */
/* The "…" menu, and the note that opens from it below. */
.more-anchor {
  display: inline-flex;
}

.item-note {
  margin: 0;
  padding-inline-start: var(--space-3);
  border-inline-start: 3px solid var(--color-border);
  color: var(--color-text-muted);
  font-size: 0.9375rem;
  overflow-wrap: anywhere;
}

.item-note strong {
  color: var(--color-text);
}

/* The AI's reason supports the title: quieter, still fully readable, a gold edge. */
.reason {
  margin: 0;
  padding-inline-start: var(--space-3);
  border-inline-start: 3px solid var(--color-accent-fill);
  color: var(--color-text-muted);
  font-size: 0.9375rem;
}

/* Stands out from the rest of the card, analysis included (gold): a blue tint, an edge and
 * an icon, so it is spotted at a glance while scanning the list. */
.same-story {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  border-inline-start: 3px solid var(--color-info);
  border-radius: calc(var(--radius) / 2);
  background: var(--color-info-soft);
  color: var(--color-text);
  font-size: 0.9375rem;
  overflow-wrap: anywhere;
}

.same-story a {
  color: var(--color-info);
}

.same-story-icon {
  margin-top: 0.15em;
  color: var(--color-info);
}

/* Forced colours drop the background: the edge stays, as a frame. */
@media (forced-colors: active) {
  .same-story {
    border: 1px solid CanvasText;
    border-inline-start-width: 3px;
  }
}

.meta {
  gap: var(--space-1) var(--space-4);
  font-size: 0.875rem;
  color: var(--color-text-muted);
}

/* Site of the item after the date, with a separator kept silent for screen readers. */
.meta .site {
  font-weight: 600;
  overflow-wrap: anywhere;
}

.meta .site a {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  color: inherit;
}

/* The separator only while date and site share a line. */
@media (min-width: 36rem) {
  .meta .site::before {
    content: '•' / '';
    margin-inline-end: var(--space-4);
  }
}

.footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin-top: var(--space-1);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

/* The "…" button: just its icon, as wide as it is tall. */
@media (max-width: 36rem) {
  .item {
    grid-template-columns: 1fr;
  }

  .score {
    flex-direction: row;
    gap: var(--space-1);
    width: auto;
    height: auto;
    padding: var(--space-1) var(--space-3);
    justify-self: start;
    border-radius: var(--radius-pill);
  }

  .score-value {
    font-size: 1.125rem;
  }
}
</style>

<style>
/* Unscoped: the note form is rendered in a portal, outside the card. */
.note-popover {
  z-index: 50;
  width: min(26rem, calc(100vw - 2rem));
  padding: var(--space-4);
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  box-shadow: var(--shadow-card);
}

.note-popover-form {
  display: grid;
  gap: var(--space-3);
}

.note-popover-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
</style>
