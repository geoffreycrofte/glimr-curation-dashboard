<script setup lang="ts">
import Icon from '../Icon.vue'
/**
 * Summary of the topic being created, full screen like the conversation: every setting
 * on one page, editable in place; nothing is saved before "Create the topic". Also the
 * one-page alternative to the conversation ("See everything on one page"). Values the
 * assistant proposed carry a mark until they are edited.
 */
import { useQueryCache } from '@pinia/colada'
import { computed, nextTick, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import ContentLangsPicker from '../ContentLangsPicker.vue'
import ChoiceList from './ChoiceList.vue'
import { api } from '../../lib/api'
import { describeError } from '../../lib/errors'
import {
  draftConfig,
  injectOnboardingDraft,
  LISTEN_PLATFORMS,
  lines,
  MAX_CONVERSATION_QUERIES,
  MAX_FEEDS,
  MAX_NEWS_QUERIES,
  parseFeeds,
  parseSlots,
  publishChoices,
  PUBLISH_CHANNELS,
  PUBLISH_EXTRAS,
  setPublishChoices,
  setToolChoices,
  siteUrl,
  toolChoices,
  TOOLS,
  type ProposedField,
  type PublishChoice,
  WEEK,
} from '../../lib/onboarding'
import { useWorkspace } from '../../lib/workspace'

const emit = defineEmits<{ back: []; restart: []; created: [] }>()

const { t, tm, rt } = useI18n()
const dayNames = computed(() =>
  (tm('settings.weekdays') as unknown[]).map((name) => rt(name as string)),
)
const TIME_ZONES: string[] = (() => {
  try {
    return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf(
      'timeZone',
    )
  } catch {
    return []
  }
})()
const id = useId()
const router = useRouter()
const queryCache = useQueryCache()
const { workspaceId } = useWorkspace()
const draft = injectOnboardingDraft()

const toolOptions = computed(() =>
  TOOLS.map((tool) => ({
    value: tool,
    label: t(`onboarding.goal.${tool}`),
    hint: t(`onboarding.goal.${tool}Hint`),
  })),
)
const publishOptions = computed(() =>
  [...PUBLISH_CHANNELS, ...PUBLISH_EXTRAS].map((value) => ({
    value: value as PublishChoice,
    label: (PUBLISH_CHANNELS as readonly string[]).includes(value)
      ? t(`onboarding.networks.channels.${value}`)
      : t(`onboarding.networks.${value}`),
  })),
)
const listenOptions = computed(() =>
  LISTEN_PLATFORMS.map((value) => ({ value, label: t(`onboarding.networks.platforms.${value}`) })),
)
/** Posts are written for the networks when the news watch or Création is on. */
const publishes = computed(() => draft.curation || draft.composeInterest)
const tools = computed({ get: () => toolChoices(draft), set: (v) => setToolChoices(draft, v) })
const publish = computed({
  get: () => publishChoices(draft),
  set: (v) => setPublishChoices(draft, v),
})

/** An edited field is no longer the assistant's proposal. */
function edited(field: ProposedField) {
  if (draft.proposed.includes(field)) draft.proposed = draft.proposed.filter((f) => f !== field)
}
const isProposed = (field: ProposedField) => draft.proposed.includes(field)

const errors = ref<{ field: string; message: string }[]>([])
const errorSummary = ref<HTMLElement>()
const creating = ref(false)
const createError = ref('')

function validate() {
  const list: { field: string; message: string }[] = []
  if (!draft.name.trim()) list.push({ field: `${id}-name`, message: t('onboarding.errors.name') })
  if (!draft.curation && !draft.engagement && !draft.composeInterest)
    list.push({ field: `${id}-tools-list`, message: t('onboarding.errors.tools') })
  if (publishes.value && draft.otherNetwork && !draft.otherNetworkName.trim())
    list.push({ field: `${id}-other`, message: t('onboarding.errors.otherNetwork') })
  if (!draft.langs.length) list.push({ field: `${id}-langs`, message: t('newTopic.langsRequired') })
  if (draft.curation && !parseSlots(draft.slots))
    list.push({ field: `${id}-slots`, message: t('settings.slotsInvalid') })
  if (draft.composeInterest && !parseSlots(draft.composeSlots))
    list.push({ field: `${id}-compose-slots`, message: t('settings.slotsInvalid') })
  if ((draft.curation || draft.composeInterest) && !draft.weekdays.length)
    list.push({ field: `${id}-days`, message: t('settings.publishDaysNone') })
  if (draft.curation && !parseFeeds(draft.feeds))
    list.push({ field: `${id}-feeds`, message: t('onboarding.errors.feeds') })
  if (draft.url.trim()) {
    try {
      new URL(siteUrl(draft.url))
    } catch {
      list.push({ field: `${id}-url`, message: t('onboarding.errors.url') })
    }
  }
  return list
}
const errorFor = (field: string) => errors.value.find((e) => e.field === field)?.message

/**
 * The board rebuilds around the new topic: its sidebar slides in while the summary
 * fades (View Transitions), unless motion is reduced. The router then focuses the
 * heading of the overview.
 */
async function openTopic(topicId: string) {
  // The draft is cleared once the summary is captured, as the overview replaces it.
  const navigate = () => {
    emit('created')
    return router.push({ name: 'overview', params: { topicId }, query: { new: '1' } })
  }
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (!document.startViewTransition || reduce) return navigate()
  // Marks this transition, so that only it slides the sidebar in (conversation.css): other
  // view transitions (the publishing island) leave the sidebar where it is.
  const root = document.documentElement
  root.dataset.transition = 'topic-created'
  try {
    await document.startViewTransition(async () => {
      await navigate()
      await nextTick()
    }).finished
  } finally {
    delete root.dataset.transition
  }
}

/**
 * The sources chosen in the conversation, once the topic exists: sites or feeds (Glimr
 * finds the feed a site declares; one it cannot read is left for the Sources settings),
 * web searches of the news watch, and conversation searches on each platform. A source
 * that fails is skipped: the setup checklist still asks for sources when none was added.
 */
async function createSources(topicId: string) {
  const name = draft.name.trim()
  const common = { default_kind: null, interval_hours: null }
  if (draft.curation) {
    for (const url of (parseFeeds(draft.feeds) ?? []).slice(0, MAX_FEEDS)) {
      const result = await api.addRss(topicId, { url, ...common }).catch(() => null)
      // A page that declares several feeds: the first one it declares.
      const first = result?.status === 'choose' ? result.candidates[0] : undefined
      if (first) await api.addRss(topicId, { url: first.url, ...common }).catch(() => undefined)
    }
    for (const query of lines(draft.newsQueries).slice(0, MAX_NEWS_QUERIES))
      await api
        .addSearchSource(topicId, { type: 'exa', label: query, config: { query }, ...common })
        .catch(() => undefined)
  }
  if (draft.engagement) {
    const queries = lines(draft.conversationQueries).slice(0, MAX_CONVERSATION_QUERIES)
    for (const platform of draft.listen)
      for (const query of queries.length ? queries : [name])
        await api
          .addSearchSource(topicId, { type: platform, label: query, config: { query }, ...common })
          .catch(() => undefined)
  }
}

async function create() {
  errors.value = validate()
  if (errors.value.length) {
    await nextTick()
    errorSummary.value?.focus()
    return
  }
  creating.value = true
  createError.value = ''
  try {
    const requests = [
      ...(publishes.value && draft.otherNetwork && draft.otherNetworkName.trim()
        ? [{ kind: 'network' as const, subject: draft.otherNetworkName.trim().slice(0, 60) }]
        : []),
    ]
    const topic = await api.createTopic({
      workspace_id: workspaceId.value!,
      name_fr: draft.name.trim(),
      name_en: draft.nameEn.trim() || undefined,
      monthly_budget_usd: draft.budget,
      config: draftConfig(draft),
      requests,
    })
    // What the person ticked that is set up apart from the config: a public feed, and
    // the first conversation searches (the name of what they promote).
    if (draft.curation && draft.feed) await api.setFeed(topic.id, true).catch(() => undefined)
    await createSources(topic.id)
    await queryCache.invalidateQueries({ key: ['topics'] })
    await openTopic(topic.id)
  } catch (err) {
    createError.value = describeError((err as Error).message, t).text
  } finally {
    creating.value = false
  }
}
</script>

<template>
  <form class="form review" novalidate @submit.prevent="create">
    <h1 tabindex="-1">{{ t('onboarding.review.title') }}</h1>
    <p>{{ t('onboarding.review.intro') }}</p>

    <div v-if="errors.length" ref="errorSummary" class="error-summary" role="alert" tabindex="-1">
      <h2>{{ t('onboarding.review.errors', errors.length) }}</h2>
      <ul>
        <li v-for="error in errors" :key="error.field">
          <a :href="`#${error.field}`">{{ error.message }}</a>
        </li>
      </ul>
    </div>

    <section :aria-labelledby="`${id}-product`">
      <h2 :id="`${id}-product`">{{ t('onboarding.review.product') }}</h2>
      <div class="form-row">
        <label :for="`${id}-name`">{{ t('onboarding.goal.name') }}</label>
        <input
          :id="`${id}-name`"
          v-model="draft.name"
          class="field"
          type="text"
          maxlength="100"
          required
          :aria-invalid="!!errorFor(`${id}-name`) || undefined"
        />
      </div>
      <div class="form-row">
        <label :for="`${id}-name-en`">
          {{ t('onboarding.review.nameEn') }} ({{ t('common.optional') }})
          <span v-if="isProposed('nameEn')" class="proposed">{{
            t('onboarding.review.proposed')
          }}</span>
        </label>
        <input
          :id="`${id}-name-en`"
          v-model="draft.nameEn"
          @input="edited('nameEn')"
          class="field"
          type="text"
          maxlength="100"
          lang="en"
          :aria-describedby="`${id}-name-en-hint`"
        />
        <p :id="`${id}-name-en-hint`" class="hint">{{ t('onboarding.review.nameEnHint') }}</p>
      </div>
      <div class="form-row">
        <label :for="`${id}-url`">
          {{ t('onboarding.goal.url') }} ({{ t('common.optional') }})
        </label>
        <input
          :id="`${id}-url`"
          v-model="draft.url"
          class="field"
          type="url"
          inputmode="url"
          :aria-invalid="!!errorFor(`${id}-url`) || undefined"
        />
      </div>
      <div class="form-row">
        <label :for="`${id}-description`">
          {{ t('onboarding.review.description') }} ({{ t('common.optional') }})
          <span v-if="isProposed('description')" class="proposed">{{
            t('onboarding.review.proposed')
          }}</span>
        </label>
        <textarea
          :id="`${id}-description`"
          v-model="draft.description"
          @input="edited('description')"
          class="field"
          rows="3"
          maxlength="2000"
        ></textarea>
      </div>
      <div class="form-row">
        <label :for="`${id}-audience`">
          {{ t('onboarding.review.audience') }} ({{ t('common.optional') }})
          <span v-if="isProposed('audience')" class="proposed">{{
            t('onboarding.review.proposed')
          }}</span>
        </label>
        <textarea
          :id="`${id}-audience`"
          v-model="draft.audience"
          @input="edited('audience')"
          class="field"
          rows="2"
          maxlength="2000"
        ></textarea>
      </div>
      <div class="form-row">
        <label :for="`${id}-messages`">
          {{ t('onboarding.review.messages') }} ({{ t('common.optional') }})
          <span v-if="isProposed('messages')" class="proposed">{{
            t('onboarding.review.proposed')
          }}</span>
        </label>
        <textarea
          :id="`${id}-messages`"
          v-model="draft.messages"
          class="field"
          rows="3"
          maxlength="4000"
          @input="edited('messages')"
        ></textarea>
      </div>
      <div class="form-row">
        <label :for="`${id}-claims`">
          {{ t('onboarding.review.claimsToAvoid') }} ({{ t('common.optional') }})
          <span v-if="isProposed('claimsToAvoid')" class="proposed">{{
            t('onboarding.review.proposed')
          }}</span>
        </label>
        <textarea
          :id="`${id}-claims`"
          v-model="draft.claimsToAvoid"
          class="field"
          rows="2"
          maxlength="4000"
          @input="edited('claimsToAvoid')"
        ></textarea>
      </div>
    </section>

    <section :aria-labelledby="`${id}-tools`">
      <h2 :id="`${id}-tools`">{{ t('onboarding.review.tools') }}</h2>
      <div :id="`${id}-tools-list`" tabindex="-1">
        <ChoiceList
          v-model="tools"
          :legend="t('onboarding.goal.tools')"
          :options="toolOptions"
          :error="errorFor(`${id}-tools-list`)"
        />
      </div>
    </section>

    <section
      v-if="draft.curation || draft.engagement || draft.composeInterest"
      :aria-labelledby="`${id}-networks`"
    >
      <h2 :id="`${id}-networks`">{{ t('onboarding.review.networks') }}</h2>
      <ChoiceList
        v-if="publishes"
        v-model="publish"
        :legend="t('onboarding.networks.publish')"
        :options="publishOptions"
      >
        <div v-if="draft.otherNetwork" class="form-row other">
          <label :for="`${id}-other`">{{ t('onboarding.networks.otherName') }}</label>
          <input
            :id="`${id}-other`"
            v-model="draft.otherNetworkName"
            class="field"
            type="text"
            maxlength="60"
            :aria-invalid="!!errorFor(`${id}-other`) || undefined"
          />
        </div>
      </ChoiceList>
      <ChoiceList
        v-if="draft.engagement"
        v-model="draft.listen"
        :legend="t('onboarding.networks.listen')"
        :options="listenOptions"
      />
    </section>

    <section :id="`${id}-langs`" tabindex="-1" :aria-labelledby="`${id}-langs-title`">
      <h2 :id="`${id}-langs-title`">
        {{ t('onboarding.review.langs') }}
        <span v-if="isProposed('langs')" class="proposed">{{
          t('onboarding.review.proposed')
        }}</span>
      </h2>
      <ContentLangsPicker
        v-model="draft.langs"
        @update:model-value="edited('langs')"
        :legend="t('newTopic.langs')"
        :hint="t('newTopic.langsHint')"
      />
    </section>

    <section v-if="draft.curation" :aria-labelledby="`${id}-matters`">
      <h2 :id="`${id}-matters`">{{ t('onboarding.review.matters') }}</h2>
      <div class="form-row">
        <label :for="`${id}-criteria`">
          {{ t('settings.criteria') }}
          <span v-if="isProposed('criteria')" class="proposed">{{
            t('onboarding.review.proposed')
          }}</span>
        </label>
        <textarea
          :id="`${id}-criteria`"
          v-model="draft.criteria"
          @input="edited('criteria')"
          class="field"
          rows="4"
          maxlength="4000"
          :aria-describedby="`${id}-criteria-hint`"
        ></textarea>
        <p :id="`${id}-criteria-hint`" class="hint">{{ t('newTopic.criteriaHint') }}</p>
      </div>
    </section>

    <section v-if="draft.engagement" :aria-labelledby="`${id}-conversations`">
      <h2 :id="`${id}-conversations`">{{ t('onboarding.review.conversations') }}</h2>
      <div class="form-row">
        <label :for="`${id}-engagement-criteria`">
          {{ t('engagement.settings.criteria') }}
          <span v-if="isProposed('engagementCriteria')" class="proposed">{{
            t('onboarding.review.proposed')
          }}</span>
        </label>
        <textarea
          :id="`${id}-engagement-criteria`"
          v-model="draft.engagementCriteria"
          @input="edited('engagementCriteria')"
          class="field"
          rows="3"
          maxlength="4000"
          :aria-describedby="`${id}-engagement-criteria-hint`"
        ></textarea>
        <p :id="`${id}-engagement-criteria-hint`" class="hint">
          {{ t('engagement.settings.criteriaHint') }}
        </p>
      </div>
    </section>

    <section :aria-labelledby="`${id}-voice`">
      <h2 :id="`${id}-voice`">{{ t('onboarding.review.voice') }}</h2>
      <div class="form-row">
        <label :for="`${id}-style`">
          {{ t('onboarding.review.style') }} ({{ t('common.optional') }})
          <span v-if="isProposed('styleRules')" class="proposed">{{
            t('onboarding.review.proposed')
          }}</span>
        </label>
        <textarea
          :id="`${id}-style`"
          v-model="draft.styleRules"
          @input="edited('styleRules')"
          class="field"
          rows="3"
          maxlength="4000"
          :aria-describedby="`${id}-style-hint`"
        ></textarea>
        <p :id="`${id}-style-hint`" class="hint">{{ t('onboarding.review.styleHint') }}</p>
      </div>
      <div v-if="publishes" class="form-row">
        <label :for="`${id}-post-rules`">
          {{ t('onboarding.review.postRules') }} ({{ t('common.optional') }})
          <span v-if="isProposed('postRules')" class="proposed">{{
            t('onboarding.review.proposed')
          }}</span>
        </label>
        <textarea
          :id="`${id}-post-rules`"
          v-model="draft.postRules"
          class="field"
          rows="2"
          maxlength="4000"
          :aria-describedby="`${id}-post-rules-hint`"
          @input="edited('postRules')"
        ></textarea>
        <p :id="`${id}-post-rules-hint`" class="hint">
          {{ t('onboarding.review.postRulesHint') }}
        </p>
      </div>
    </section>

    <section v-if="draft.curation || draft.engagement" :aria-labelledby="`${id}-sources`">
      <h2 :id="`${id}-sources`">{{ t('onboarding.review.sources') }}</h2>
      <div v-if="draft.curation" class="form-row">
        <label :for="`${id}-feeds`">{{ t('onboarding.thread.sources.feeds') }}</label>
        <textarea
          :id="`${id}-feeds`"
          v-model="draft.feeds"
          class="field"
          rows="3"
          inputmode="url"
          autocomplete="off"
          spellcheck="false"
          :aria-invalid="!!errorFor(`${id}-feeds`) || undefined"
          :aria-describedby="`${id}-feeds-hint`"
        ></textarea>
        <p :id="`${id}-feeds-hint`" class="hint">
          {{ t('onboarding.thread.sources.feedsHint', { max: MAX_FEEDS }) }}
        </p>
      </div>
      <div v-if="draft.curation" class="form-row">
        <label :for="`${id}-news-queries`">
          {{ t('onboarding.thread.sources.newsQueries') }}
          <span v-if="isProposed('newsQueries')" class="proposed">{{
            t('onboarding.review.proposed')
          }}</span>
        </label>
        <textarea
          :id="`${id}-news-queries`"
          v-model="draft.newsQueries"
          class="field"
          rows="3"
          autocomplete="off"
          :aria-describedby="`${id}-news-queries-hint`"
          @input="edited('newsQueries')"
        ></textarea>
        <p :id="`${id}-news-queries-hint`" class="hint">
          {{ t('onboarding.thread.sources.newsQueriesHint', { max: MAX_NEWS_QUERIES }) }}
        </p>
      </div>
      <div v-if="draft.engagement" class="form-row">
        <label :for="`${id}-conversation-queries`">
          {{ t('onboarding.thread.sources.conversationQueries') }}
          <span v-if="isProposed('conversationQueries')" class="proposed">{{
            t('onboarding.review.proposed')
          }}</span>
        </label>
        <textarea
          :id="`${id}-conversation-queries`"
          v-model="draft.conversationQueries"
          class="field"
          rows="2"
          autocomplete="off"
          :aria-describedby="`${id}-conversation-queries-hint`"
          @input="edited('conversationQueries')"
        ></textarea>
        <p :id="`${id}-conversation-queries-hint`" class="hint">
          {{
            t('onboarding.thread.sources.conversationQueriesHint', {
              max: MAX_CONVERSATION_QUERIES,
            })
          }}
        </p>
      </div>
    </section>

    <section v-if="draft.curation || draft.composeInterest" :aria-labelledby="`${id}-rhythm`">
      <h2 :id="`${id}-rhythm`">{{ t('onboarding.review.rhythm') }}</h2>
      <div v-if="draft.curation" class="pair">
        <div class="form-row">
          <label :for="`${id}-per-day`">
            {{
              draft.composeInterest
                ? t('onboarding.thread.curationPostsPerDay')
                : t('settings.postsPerDay')
            }}
            <span v-if="isProposed('postsPerDay')" class="proposed">{{
              t('onboarding.review.proposed')
            }}</span>
          </label>
          <input
            :id="`${id}-per-day`"
            v-model.number="draft.postsPerDay"
            @input="edited('postsPerDay')"
            class="field small"
            type="number"
            min="0"
            max="10"
            step="1"
          />
        </div>
        <div class="form-row">
          <label :for="`${id}-slots`">
            {{ draft.composeInterest ? t('onboarding.thread.curationSlots') : t('settings.slots') }}
            <span v-if="isProposed('slots')" class="proposed">{{
              t('onboarding.review.proposed')
            }}</span>
          </label>
          <input
            :id="`${id}-slots`"
            v-model="draft.slots"
            @input="edited('slots')"
            class="field"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            :aria-invalid="!!errorFor(`${id}-slots`) || undefined"
            :aria-describedby="`${id}-slots-hint`"
          />
          <p :id="`${id}-slots-hint`" class="hint">{{ t('settings.slotsHint') }}</p>
        </div>
      </div>
      <div v-if="draft.composeInterest" class="pair">
        <div class="form-row">
          <label :for="`${id}-compose-per-day`">{{
            t('onboarding.thread.composePostsPerDay')
          }}</label>
          <input
            :id="`${id}-compose-per-day`"
            v-model.number="draft.composePostsPerDay"
            class="field small"
            type="number"
            min="0"
            max="10"
            step="1"
          />
        </div>
        <div class="form-row">
          <label :for="`${id}-compose-slots`">{{ t('onboarding.thread.composeSlots') }}</label>
          <input
            :id="`${id}-compose-slots`"
            v-model="draft.composeSlots"
            class="field"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            :aria-invalid="!!errorFor(`${id}-compose-slots`) || undefined"
            :aria-describedby="`${id}-compose-slots-hint`"
          />
          <p :id="`${id}-compose-slots-hint`" class="hint">{{ t('settings.slotsHint') }}</p>
        </div>
      </div>
      <fieldset :id="`${id}-days`" class="days" tabindex="-1">
        <legend>{{ t('settings.publishDays') }}</legend>
        <div class="day-list">
          <label v-for="day in WEEK" :key="day" class="check">
            <input v-model="draft.weekdays" type="checkbox" :value="day" />
            <span class="day-name">{{ dayNames[day] }}</span>
          </label>
        </div>
      </fieldset>
      <div class="form-row">
        <label :for="`${id}-tz`">{{ t('settings.timezone') }}</label>
        <select v-if="TIME_ZONES.length" :id="`${id}-tz`" v-model="draft.timezone" class="field">
          <option v-if="!TIME_ZONES.includes(draft.timezone)" :value="draft.timezone">
            {{ draft.timezone }}
          </option>
          <option v-for="zone in TIME_ZONES" :key="zone" :value="zone">{{ zone }}</option>
        </select>
        <input v-else :id="`${id}-tz`" v-model="draft.timezone" class="field" type="text" />
      </div>
    </section>

    <section :aria-labelledby="`${id}-budget`">
      <h2 :id="`${id}-budget`">{{ t('onboarding.review.budget') }}</h2>
      <div class="form-row">
        <label :for="`${id}-budget-input`">{{ t('onboarding.review.budgetLabel') }}</label>
        <input
          :id="`${id}-budget-input`"
          v-model.number="draft.budget"
          class="field small"
          type="number"
          min="0"
          max="10000"
          step="1"
          :aria-describedby="`${id}-budget-hint`"
        />
        <p :id="`${id}-budget-hint`" class="hint">{{ t('onboarding.review.budgetHint') }}</p>
      </div>
    </section>

    <div class="actions">
      <button type="submit" class="button" data-variant="primary" :disabled="creating">
        {{ creating ? t('onboarding.review.creating') : t('onboarding.review.create') }}
      </button>
      <button type="button" class="button" @click="emit('back')">
        {{ t('onboarding.review.backToThread') }}
      </button>
      <button type="button" class="button" @click="emit('restart')">
        {{ t('onboarding.review.restart') }}
      </button>
    </div>
    <p v-if="createError" class="notice notice-inline" data-tone="danger" role="alert">
      <Icon name="alert-circle" />
      <span>{{ createError }}</span>
    </p>
  </form>
</template>

<style scoped>
.review {
  display: grid;
  gap: var(--space-5);
}

.review h1,
.review > p {
  margin: 0;
}

.review section {
  display: grid;
  gap: var(--space-4);
  padding-top: var(--space-4);
  border-top: 1px solid var(--color-border-subtle);
}

.review section h2 {
  margin: 0;
}

.days {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.days legend {
  padding: 0;
  font-weight: 650;
}

.day-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0 var(--space-5);
}

.check {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 2.75rem;
}

.check input {
  width: 1.25rem;
  height: 1.25rem;
  accent-color: var(--color-accent-text);
}

/* French day names are lowercase (they fit in a sentence): a label starts uppercase. */
.day-name::first-letter {
  text-transform: uppercase;
}

/* Where a value comes from: the assistant proposed it, the person has not edited it. */
.proposed {
  display: inline-block;
  margin-inline-start: var(--space-2);
  padding: 0 var(--space-2);
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  color: var(--color-text-muted);
  font-size: 0.8125rem;
  font-weight: 500;
  vertical-align: middle;
}

.other {
  padding-left: calc(1.25rem + var(--space-3));
}

.field {
  width: 100%;
}

.small {
  max-width: 8rem;
}

textarea.field {
  resize: vertical;
}

.pair {
  display: grid;
  align-items: start;
  grid-template-columns: repeat(auto-fit, minmax(min(14rem, 100%), 1fr));
  gap: var(--space-4);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.error-summary {
  padding: var(--space-4) var(--space-5);
  border: 2px solid var(--color-danger);
  border-radius: var(--radius);
  background: var(--color-surface);
}

.error-summary h2 {
  margin: 0 0 var(--space-2);
  font-size: 1.125rem;
}

.error-summary ul {
  margin: 0;
}
</style>
