<script setup lang="ts">
/**
 * The app's shortcuts (long press on the installed icon, manifest "shortcuts"): a page of
 * its own with the form, and a choice of the topic it goes to. "add-link": the news watch's
 * "Add a link" form. "create-from-link": a new post of Création written from a link.
 * Only the topics with the tool turned on are offered; the last topic opened comes first.
 */
import { useMutation, useQuery } from '@pinia/colada'
import { computed, nextTick, onMounted, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import AddItemForm from '../components/AddItemForm.vue'
import Icon from '../components/Icon.vue'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { lastTopic } from '../lib/last-topic'
import { useWorkspace } from '../lib/workspace'

const props = defineProps<{ action: string }>()
const { t, locale } = useI18n()
const router = useRouter()
const id = useId()
const { workspaces, workspaceId } = useWorkspace()

const MODULES = { 'add-link': 'curation', 'create-from-link': 'compose' } as const
const module = computed(() => MODULES[props.action as keyof typeof MODULES])
const isAddLink = computed(() => props.action === 'add-link')

if (!module.value) void router.replace({ name: 'home' })

/** Every active topic with its tools: the list of topics does not carry the config. */
const topicsQuery = useQuery({
  key: ['shortcut-topics'],
  query: async () => {
    const topics = (await api.topics()).filter((tp) => tp.active)
    const configs = await Promise.all(topics.map((tp) => api.topic(tp.id)))
    return topics.map((tp, i) => ({ ...tp, modules: configs[i]!.config.modules }))
  },
})

const eligible = computed(() =>
  (topicsQuery.data.value ?? []).filter((tp) => module.value && tp.modules[module.value]),
)
const topicName = (tp: { name_fr: string; name_en: string }) =>
  locale.value === 'fr' ? tp.name_fr : tp.name_en

/** Grouped by workspace when the person belongs to several, theirs first. */
const groups = computed(() => {
  const order = [...workspaces.value].sort(
    (a, b) =>
      Number(b.workspace.id === workspaceId.value) - Number(a.workspace.id === workspaceId.value),
  )
  return order
    .map((m) => ({
      id: m.workspace.id,
      name: m.workspace.name,
      topics: eligible.value.filter((tp) => tp.workspace_id === m.workspace.id),
    }))
    .filter((g) => g.topics.length)
})

const topicId = ref('')
watch(
  eligible,
  (list) => {
    if (topicId.value && list.some((tp) => tp.id === topicId.value)) return
    const last = lastTopic()
    topicId.value =
      list.find((tp) => tp.id === last)?.id ?? groups.value[0]?.topics[0]?.id ?? list[0]?.id ?? ''
  },
  { immediate: true },
)

// Create from a link.
const link = ref('')
const subject = ref('')
const notes = ref('')
const createError = ref('')
const { mutate: create, isLoading: creating } = useMutation({
  mutation: async () => {
    const url = link.value.trim()
    const title = subject.value.trim().slice(0, 300)
    const created = await api.createComposition(topicId.value, {
      subject: title,
      mode: 'links',
      notes: notes.value,
      link: url,
      sources: [{ url, title: title || url, selected: true }],
    })
    await router.push({
      name: 'composition',
      params: { topicId: topicId.value, compositionId: created.id },
    })
  },
  onError(err) {
    createError.value = describeError(err.message, t).text
  },
})

// The router focuses the heading after a navigation: the first field takes it afterwards.
const ready = computed(() => !!topicId.value)
onMounted(() => {
  watch(
    ready,
    async (ok) => {
      if (!ok) return
      await nextTick()
      requestAnimationFrame(() => {
        const field = document.querySelector<HTMLInputElement>(
          isAddLink.value ? '.shortcut input[type="url"]' : `#${CSS.escape(`${id}-link`)}`,
        )
        field?.focus()
      })
    },
    { immediate: true },
  )
})
</script>

<template>
  <div class="shortcut">
    <h1 tabindex="-1">{{ t(`shortcuts.${isAddLink ? 'addLink' : 'createFromLink'}`) }}</h1>

    <p v-if="topicsQuery.isLoading.value" role="status">{{ t('common.loading') }}</p>
    <p
      v-else-if="topicsQuery.error.value"
      class="notice notice-inline"
      data-tone="danger"
      role="alert"
    >
      <Icon name="alert-circle" />
      <span>{{ describeError(topicsQuery.error.value.message, t).text }}</span>
    </p>
    <div v-else-if="!eligible.length" class="empty">
      <p>{{ t(`shortcuts.noTopic.${isAddLink ? 'curation' : 'compose'}`) }}</p>
      <RouterLink :to="{ name: 'home' }" class="button">{{ t('shortcuts.home') }}</RouterLink>
    </div>

    <template v-else>
      <div class="form-row topic">
        <label :for="`${id}-topic`">{{ t('shortcuts.topic') }}</label>
        <select :id="`${id}-topic`" v-model="topicId" class="field">
          <template v-if="groups.length > 1">
            <optgroup v-for="g in groups" :key="g.id" :label="g.name">
              <option v-for="tp in g.topics" :key="tp.id" :value="tp.id">
                {{ topicName(tp) }}
              </option>
            </optgroup>
          </template>
          <template v-else>
            <option v-for="tp in eligible" :key="tp.id" :value="tp.id">{{ topicName(tp) }}</option>
          </template>
        </select>
      </div>

      <template v-if="isAddLink">
        <AddItemForm :key="topicId" :topic-id="topicId" standalone />
        <p class="more">
          <RouterLink :to="{ name: 'board', params: { topicId } }">
            {{ t('shortcuts.openBoard') }}
          </RouterLink>
        </p>
      </template>

      <form v-else class="form" @submit.prevent="create()">
        <div class="form-row">
          <label :for="`${id}-link`">{{ t('addItem.url') }}</label>
          <input
            :id="`${id}-link`"
            v-model="link"
            class="field"
            type="url"
            required
            autocomplete="url"
          />
        </div>
        <div class="form-row">
          <label :for="`${id}-subject`"
            >{{ t('compose.subject') }} ({{ t('common.optional') }})</label
          >
          <input
            :id="`${id}-subject`"
            v-model="subject"
            class="field"
            type="text"
            maxlength="300"
          />
        </div>
        <div class="form-row">
          <label :for="`${id}-notes`">{{ t('compose.notesOptional') }}</label>
          <textarea
            :id="`${id}-notes`"
            v-model="notes"
            class="field"
            rows="4"
            :aria-describedby="`${id}-notes-hint`"
          />
          <p :id="`${id}-notes-hint`" class="hint">{{ t('compose.notesHint.links') }}</p>
        </div>
        <p v-if="createError" class="notice notice-inline" data-tone="danger" role="alert">
          <Icon name="alert-circle" />
          <span>{{ createError }}</span>
        </p>
        <div>
          <button type="submit" class="button" data-variant="primary" :disabled="creating">
            {{ creating ? t('shortcuts.creating') : t('shortcuts.create') }}
          </button>
        </div>
      </form>
    </template>
  </div>
</template>

<style scoped>
.shortcut {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  max-width: 40rem;
}

.topic {
  max-width: 24rem;
}

.form {
  padding: var(--space-5) var(--space-6) var(--space-6);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  box-shadow: var(--shadow-card);
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
}

.more {
  margin: 0;
}
</style>
