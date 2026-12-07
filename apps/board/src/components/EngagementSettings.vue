<script setup lang="ts">
import { useMutation, useQueryCache } from '@pinia/colada'
import { ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api, type TopicWithConfig } from '../lib/api'
import { describeError } from '../lib/errors'
import { toast } from '../lib/toast'
import BacklogLimitField from './BacklogLimitField.vue'

/** How the engagement triage judges conversations: user settings of the topic. */
const props = defineProps<{ topic: TopicWithConfig }>()
const { t } = useI18n()
const id = useId()
const queryCache = useQueryCache()

const criteria = ref(props.topic.config.engagement.criteria)
const threshold = ref(props.topic.config.engagement.threshold)
const maxAge = ref(props.topic.config.engagement.max_age_days)
const pauseAbove = ref(props.topic.config.engagement.pause_above)
// Weekly limit of replies per community: a box, then the number (null: no reminder).
const weeklyOn = ref(props.topic.config.engagement.weekly_replies !== null)
const weeklyCount = ref(props.topic.config.engagement.weekly_replies ?? 3)
watch(weeklyOn, (on) => on && !weeklyCount.value && (weeklyCount.value = 3))
// Excluded accounts, one per line (Bluesky handle, Hacker News username or profile link).
const accounts = ref(props.topic.config.engagement.excluded_accounts.join('\n'))
const accountList = () =>
  accounts.value
    .split(/[\n,]/)
    .map((a) => a.trim())
    .filter(Boolean)
const message = ref('')
const isError = ref(false)

const { mutate, isLoading } = useMutation({
  mutation: () =>
    api.updateConfig(props.topic.id, {
      engagement: {
        criteria: criteria.value,
        threshold: threshold.value,
        max_age_days: maxAge.value,
        pause_above: pauseAbove.value,
        weekly_replies: weeklyOn.value ? weeklyCount.value : null,
        excluded_accounts: accountList(),
      },
    }),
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
</script>

<template>
  <form class="section-stack engagement-settings" @submit.prevent="mutate()">
    <section class="section-card" :aria-labelledby="`${id}-title`">
      <h2 :id="`${id}-title`" class="section-title">{{ t('engagement.settings.title') }}</h2>
      <p class="hint">{{ t('engagement.settings.intro') }}</p>
      <p class="hint">
        {{ t('engagement.settings.product') }}
        <RouterLink
          :to="{ name: 'settings', params: { topicId: topic.id }, query: { tab: 'product' } }"
        >
          {{ t('engagement.settings.productLink') }}
        </RouterLink>
      </p>
      <div class="form-row">
        <label :for="`${id}-criteria`">{{ t('engagement.settings.criteria') }}</label>
        <textarea
          :id="`${id}-criteria`"
          v-model="criteria"
          class="field"
          rows="5"
          maxlength="4000"
          :placeholder="t('engagement.settings.criteriaPlaceholder')"
          :aria-describedby="`${id}-criteria-hint`"
        ></textarea>
        <p :id="`${id}-criteria-hint`" class="hint">{{ t('engagement.settings.criteriaHint') }}</p>
      </div>
      <div class="pair">
        <div class="form-row">
          <label :for="`${id}-threshold`">{{ t('engagement.settings.threshold') }}</label>
          <input
            :id="`${id}-threshold`"
            v-model.number="threshold"
            class="field number"
            type="number"
            min="0"
            max="100"
            step="1"
            required
            :aria-describedby="`${id}-threshold-hint`"
          />
          <p :id="`${id}-threshold-hint`" class="hint">
            {{ t('engagement.settings.thresholdHint') }}
          </p>
        </div>
        <div class="form-row">
          <label :for="`${id}-age`">{{ t('engagement.settings.maxAge') }}</label>
          <input
            :id="`${id}-age`"
            v-model.number="maxAge"
            class="field number"
            type="number"
            min="1"
            max="90"
            step="1"
            required
            :aria-describedby="`${id}-age-hint`"
          />
          <p :id="`${id}-age-hint`" class="hint">{{ t('engagement.settings.maxAgeHint') }}</p>
        </div>
      </div>
      <div class="subsection weekly">
        <div class="form-check">
          <input
            :id="`${id}-weekly-on`"
            v-model="weeklyOn"
            type="checkbox"
            :aria-describedby="`${id}-weekly-hint`"
          />
          <label :for="`${id}-weekly-on`">{{ t('engagement.settings.weeklyLimit') }}</label>
        </div>
        <div v-if="weeklyOn" class="form-row">
          <label :for="`${id}-weekly`">{{ t('engagement.settings.weeklyLimitCount') }}</label>
          <input
            :id="`${id}-weekly`"
            v-model.number="weeklyCount"
            class="field number"
            type="number"
            min="1"
            max="50"
            step="1"
            required
            :aria-describedby="`${id}-weekly-hint`"
          />
        </div>
        <p :id="`${id}-weekly-hint`" class="hint">{{ t('engagement.settings.weeklyLimitHint') }}</p>
      </div>
      <BacklogLimitField v-model="pauseAbove" module="engagement" class="subsection" />
      <div class="form-row subsection">
        <label :for="`${id}-accounts`">{{ t('engagement.settings.excludedAccounts') }}</label>
        <textarea
          :id="`${id}-accounts`"
          v-model="accounts"
          class="field"
          rows="3"
          spellcheck="false"
          autocapitalize="off"
          placeholder="name.bsky.social"
          :aria-describedby="`${id}-accounts-hint`"
        ></textarea>
        <p :id="`${id}-accounts-hint`" class="hint">
          {{ t('engagement.settings.excludedAccountsHint') }}
        </p>
      </div>
      <div class="section-actions">
        <button type="submit" class="button" data-variant="primary" :disabled="isLoading">
          {{ isLoading ? t('common.saving') : t('common.save') }}
        </button>
        <p role="status" :class="{ error: isError }">{{ message }}</p>
      </div>
    </section>
  </form>
</template>

<style scoped>
.engagement-settings p {
  margin: 0;
}

textarea.field {
  width: 100%;
  resize: vertical;
}

.pair {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(14rem, 100%), 1fr));
  gap: var(--space-4);
}

.number {
  max-width: 8rem;
}

.weekly {
  display: grid;
  gap: var(--space-2);
}
</style>
