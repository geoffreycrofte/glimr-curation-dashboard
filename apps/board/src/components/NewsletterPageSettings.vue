<script setup lang="ts">
/**
 * Public page of the newsletter: its address, what it says in each language, its look
 * (offers with page branding) and how sign-ups reach the newsletter service.
 */
import {
  isPageSlug,
  PAGE_MAX_LINKS,
  PAGE_SLUG_MAX,
  planFeatures,
  suggestPageSlug,
  type Lang,
  type TopicConfig,
} from '@glimr/shared'
import { useMutation, useQuery, useQueryCache } from '@pinia/colada'
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api, type TopicWithConfig } from '../lib/api'
import { describeError } from '../lib/errors'
import { contentLangName } from '../lib/langs'
import { toast } from '../lib/toast'
import { useWorkspace } from '../lib/workspace'
import Icon from './Icon.vue'

const props = defineProps<{ topic: TopicWithConfig }>()
const { t } = useI18n()
const id = useId()
const queryCache = useQueryCache()
const { workspaceId } = useWorkspace()

const { data: credentials } = useQuery({
  key: () => ['credentials', workspaceId.value ?? ''],
  query: () => api.credentials(workspaceId.value!),
  enabled: () => !!workspaceId.value,
})
const { data: plan } = useQuery({
  key: () => ['workspace-plan', workspaceId.value ?? ''],
  query: () => api.workspacePlan(workspaceId.value!),
  enabled: () => !!workspaceId.value,
})
const features = computed(() => planFeatures(plan.value?.plan))

const config = computed(() => props.topic.config)
const newsletter = computed(() => config.value.newsletter)
const service = computed(() =>
  credentials.value?.find((c) => c.provider === newsletter.value.provider),
)

function editable(source: TopicConfig): TopicConfig['page'] {
  const page = structuredClone(source.page)
  for (const lang of source.output_langs) page.description[lang] ??= ''
  return page
}
const form = ref<TopicConfig['page']>(editable(config.value))
const slug = ref(
  props.topic.page_slug ?? suggestPageSlug(newsletter.value.title.fr || props.topic.name_fr),
)
/** Links typed one per line: the textarea's text, turned into the list on save. */
const linksText = ref(form.value.links.join('\n'))
watch(
  () => props.topic,
  (topic) => {
    form.value = editable(topic.config)
    linksText.value = form.value.links.join('\n')
    if (topic.page_slug) slug.value = topic.page_slug
  },
)

const slugValid = computed(() => isPageSlug(slug.value))
const root = computed(() => `${window.location.origin}/n/${props.topic.page_slug ?? slug.value}`)
const pageUrl = (lang: Lang) => `${root.value}/${lang}`
/** A language has a page once a list is chosen for it (Newsletter tab). */
const hasList = (lang: Lang) => !!newsletter.value.lists[lang]
const live = computed(() => form.value.enabled && !!props.topic.page_slug)

const message = ref('')
const isError = ref(false)
const { mutate, isLoading } = useMutation({
  mutation: async () => {
    if (slug.value !== props.topic.page_slug) await api.setPageSlug(props.topic.id, slug.value)
    const links = linksText.value
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, PAGE_MAX_LINKS)
    return api.updateConfig(props.topic.id, { page: { ...form.value, links } })
  },
  async onSuccess() {
    isError.value = false
    message.value = ''
    toast(t('common.saved'))
    await queryCache.invalidateQueries({ key: ['topic', props.topic.id] })
  },
  onError(err) {
    isError.value = true
    message.value = describeError(err.message, t).text
  },
})

async function copy(lang: Lang) {
  try {
    await navigator.clipboard.writeText(pageUrl(lang))
    isError.value = false
    message.value = t('settings.page.copied')
  } catch (err) {
    isError.value = true
    message.value = describeError((err as Error).message, t).text
  }
}
</script>

<template>
  <form
    class="section-stack page-settings"
    :aria-labelledby="`${id}-title`"
    @submit.prevent="mutate()"
  >
    <div class="section-card">
      <h2 :id="`${id}-title`" class="section-title">{{ t('settings.page.title') }}</h2>
      <p class="hint">{{ t('settings.page.intro') }}</p>

      <div class="form-check">
        <input :id="`${id}-enabled`" v-model="form.enabled" type="checkbox" />
        <label :for="`${id}-enabled`">{{ t('settings.page.enabled') }}</label>
      </div>

      <div class="form-row">
        <label :for="`${id}-slug`">{{ t('settings.page.slug') }}</label>
        <div class="slug">
          <span class="slug-prefix" aria-hidden="true">glimr.cc/n/</span>
          <input
            :id="`${id}-slug`"
            v-model.trim="slug"
            class="field"
            type="text"
            required
            spellcheck="false"
            autocapitalize="off"
            :maxlength="PAGE_SLUG_MAX"
            :aria-invalid="!slugValid || undefined"
            :aria-describedby="`${id}-slug-hint`"
          />
        </div>
        <p :id="`${id}-slug-hint`" class="hint">{{ t('settings.page.slugHint') }}</p>
      </div>

      <h3 class="subtitle">{{ t('settings.page.langs') }}</h3>
      <ul class="langs">
        <li v-for="lang in config.output_langs" :key="lang">
          <span class="lang-name">{{ contentLangName(lang) }}</span>
          <template v-if="!hasList(lang)">
            <span class="badge" data-tone="accent">{{ t('settings.page.noList') }}</span>
            <RouterLink :to="{ query: { tab: 'newsletter' } }">{{
              t('settings.page.chooseList')
            }}</RouterLink>
          </template>
          <template v-else-if="live">
            <span class="badge" data-tone="success">{{ t('settings.page.online') }}</span>
            <a :href="pageUrl(lang)" target="_blank" rel="noopener">
              {{ t('settings.page.open', { lang: contentLangName(lang) }) }}
              <Icon name="external-link" :size="16" />
            </a>
            <button type="button" class="button" data-variant="ghost" @click="copy(lang)">
              {{ t('settings.page.copy') }}
            </button>
          </template>
          <span v-else class="badge">{{ t('settings.page.offline') }}</span>
        </li>
      </ul>
    </div>

    <fieldset class="section-card">
      <legend class="section-title">{{ t('settings.page.signup') }}</legend>
      <p v-if="credentials && !service" class="notice">
        {{ t('settings.page.noKey') }}
        <RouterLink to="/connections">{{ t('nav.connections') }}</RouterLink>
      </p>
      <div v-if="newsletter.provider === 'brevo'" class="form-row">
        <label :for="`${id}-doi`">{{ t('settings.page.doiTemplate') }}</label>
        <select
          :id="`${id}-doi`"
          v-model="form.brevo_doi_template_id"
          class="field"
          :aria-describedby="`${id}-doi-hint`"
        >
          <option :value="null">{{ t('settings.page.noTemplate') }}</option>
          <option v-for="tpl in service?.meta.templates ?? []" :key="tpl.id" :value="tpl.id">
            {{ tpl.name }}
          </option>
        </select>
        <p :id="`${id}-doi-hint`" class="hint">{{ t('settings.page.doiTemplateHint') }}</p>
      </div>
      <p v-else class="hint">{{ t('settings.page.sendfoxHint') }}</p>
      <div class="form-row">
        <label :for="`${id}-privacy`">{{ t('settings.page.privacy') }}</label>
        <input
          :id="`${id}-privacy`"
          v-model.trim="form.privacy_url"
          class="field"
          type="url"
          inputmode="url"
          placeholder="https://"
          :aria-describedby="`${id}-privacy-hint`"
        />
        <p :id="`${id}-privacy-hint`" class="hint">{{ t('settings.page.privacyHint') }}</p>
      </div>
      <p class="hint">{{ t('settings.page.protection') }}</p>
    </fieldset>

    <fieldset v-for="lang in config.output_langs" :key="lang" class="section-card lang-block">
      <legend class="section-title">{{ contentLangName(lang) }}</legend>
      <div class="form-row">
        <label :for="`${id}-desc-${lang}`">
          {{ t('settings.page.description', { lang: contentLangName(lang) }) }}
        </label>
        <textarea
          :id="`${id}-desc-${lang}`"
          v-model="form.description[lang]"
          class="field"
          rows="3"
          maxlength="600"
          :lang="lang"
          :aria-describedby="`${id}-desc-hint`"
        ></textarea>
      </div>
      <p :id="`${id}-desc-hint`" class="hint">{{ t('settings.page.descriptionHint') }}</p>
    </fieldset>

    <fieldset class="section-card">
      <legend class="section-title">{{ t('settings.page.look') }}</legend>
      <template v-if="features.page_branding">
        <p class="hint">{{ t('settings.page.lookHint') }}</p>
        <div class="form-row">
          <label :for="`${id}-cover`">{{ t('settings.page.cover') }}</label>
          <input
            :id="`${id}-cover`"
            v-model.trim="form.cover_url"
            class="field"
            type="url"
            inputmode="url"
            pattern="https://.*"
            placeholder="https://"
            :aria-describedby="`${id}-cover-hint`"
          />
          <p :id="`${id}-cover-hint`" class="hint">{{ t('settings.page.coverHint') }}</p>
        </div>
        <div class="form-row">
          <label :for="`${id}-links`">{{ t('settings.page.links') }}</label>
          <textarea
            :id="`${id}-links`"
            v-model="linksText"
            class="field"
            rows="3"
            spellcheck="false"
            :aria-describedby="`${id}-links-hint`"
          ></textarea>
          <p :id="`${id}-links-hint`" class="hint">
            {{ t('settings.page.linksHint', { max: PAGE_MAX_LINKS }) }}
          </p>
        </div>
      </template>
      <p v-else class="notice">
        {{ t('settings.page.brandingLocked') }}
        <RouterLink :to="{ name: 'profile', query: { tab: 'workspace', offer: 'open' } }">{{
          t('settings.page.seeOffers')
        }}</RouterLink>
      </p>
      <p class="hint">
        {{ features.glimr_mention ? t('settings.page.mentionOn') : t('settings.page.mentionOff') }}
      </p>
    </fieldset>

    <div class="section-actions">
      <button
        type="submit"
        class="button"
        data-variant="primary"
        :disabled="isLoading || !slugValid"
      >
        {{ isLoading ? t('common.saving') : t('common.save') }}
      </button>
      <p role="status" :class="{ error: isError }">{{ message }}</p>
    </div>
  </form>
</template>

<style scoped>
.page-settings p {
  margin: 0;
}

.form-check label {
  font-weight: 600;
}

.slug {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.slug-prefix {
  color: var(--color-text-muted);
  font-family: var(--font-mono, ui-monospace, monospace);
}

.slug .field {
  flex: 1;
  min-width: 0;
}

.subtitle {
  margin: var(--space-2) 0 0;
  font-size: 1rem;
}

.langs {
  display: grid;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.langs li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-3);
}

.lang-name {
  min-width: 8rem;
  font-weight: 600;
}

.lang-name::first-letter,
.lang-block legend::first-letter {
  text-transform: uppercase;
}

textarea.field {
  width: 100%;
  resize: vertical;
}
</style>
