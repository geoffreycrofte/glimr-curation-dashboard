<script setup lang="ts">
/**
 * Admin space: gives a workspace an offer (Essential or Pro), until a date or with no end.
 * The workspace then runs and gets the offer whatever its billing says; at the end, it goes
 * back to its own offer.
 */
import type { Plan } from '@glimr/shared'
import { useQueryCache } from '@pinia/colada'
import { computed, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '../../lib/api'
import { describeError } from '../../lib/errors'
import { toast } from '../../lib/toast'

const props = defineProps<{
  workspaceId: string
  workspaceName: string
  plan: Plan
  gifted: boolean
  giftUntil: string | null
  planBeforeGift: Plan | null
}>()
const { t, d } = useI18n()
const id = useId()
const queryCache = useQueryCache()

const active = computed(
  () => props.gifted && (!props.giftUntil || Date.parse(props.giftUntil) > Date.now()),
)
const open = ref(false)
const giftPlan = ref<'essential' | 'pro'>('pro')
const endless = ref(false)
/** Tomorrow, as the earliest end (yyyy-mm-dd, local time). */
const tomorrow = (() => {
  const day = new Date()
  day.setDate(day.getDate() + 1)
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
})()
const until = ref('')
const busy = ref(false)

async function refresh() {
  await queryCache.invalidateQueries({ key: ['admin', 'workspaces'] })
  await queryCache.invalidateQueries({ key: ['admin', 'workspace-stats'] })
  await queryCache.invalidateQueries({ key: ['workspace-plan'] })
}

async function give() {
  busy.value = true
  try {
    // The gift lasts until the end of the chosen day.
    const end = endless.value ? null : new Date(`${until.value}T23:59:59`).toISOString()
    await api.adminGiftPlan(props.workspaceId, giftPlan.value, end)
    toast(
      end
        ? t('admin.gift.given', {
            name: props.workspaceName,
            plan: t(`plans.names.${giftPlan.value}`),
            date: d(new Date(end), { dateStyle: 'long' }),
          })
        : t('admin.gift.givenEndless', {
            name: props.workspaceName,
            plan: t(`plans.names.${giftPlan.value}`),
          }),
    )
    open.value = false
    await refresh()
  } catch (err) {
    toast(describeError((err as Error).message, t).text)
  } finally {
    busy.value = false
  }
}

async function end() {
  busy.value = true
  try {
    await api.adminEndPlanGift(props.workspaceId)
    toast(t('admin.gift.ended', { name: props.workspaceName }))
    await refresh()
  } catch (err) {
    toast(describeError((err as Error).message, t).text)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="gift">
    <template v-if="active">
      <p class="state">
        {{
          giftUntil
            ? t('admin.gift.until', {
                plan: t(`plans.names.${plan}`),
                date: d(new Date(giftUntil), { dateStyle: 'medium' }),
              })
            : t('admin.gift.endless', { plan: t(`plans.names.${plan}`) })
        }}
        <template v-if="planBeforeGift">
          {{ t('admin.gift.then', { plan: t(`plans.names.${planBeforeGift}`) }) }}
        </template>
      </p>
      <button type="button" class="button" data-size="small" :disabled="busy" @click="end">
        {{ t('admin.gift.end') }}
      </button>
    </template>
    <template v-else>
      <button
        type="button"
        class="button"
        data-size="small"
        :aria-expanded="open"
        :aria-controls="`${id}-form`"
        @click="open = !open"
      >
        {{ t('admin.gift.open') }}
      </button>
      <form v-show="open" :id="`${id}-form`" class="form" @submit.prevent="give">
        <label :for="`${id}-plan`">{{ t('admin.gift.plan') }}</label>
        <select :id="`${id}-plan`" v-model="giftPlan" class="field">
          <option value="essential">{{ t('plans.names.essential') }}</option>
          <option value="pro">{{ t('plans.names.pro') }}</option>
        </select>
        <label :for="`${id}-until`">{{ t('admin.gift.untilLabel') }}</label>
        <input
          :id="`${id}-until`"
          v-model="until"
          class="field"
          type="date"
          :min="tomorrow"
          :required="!endless"
          :disabled="endless"
        />
        <div class="form-check">
          <input :id="`${id}-endless`" v-model="endless" type="checkbox" />
          <label :for="`${id}-endless`">{{ t('admin.gift.endlessLabel') }}</label>
        </div>
        <button
          type="submit"
          class="button"
          data-variant="primary"
          data-size="small"
          :disabled="busy"
        >
          {{ t('admin.gift.submit') }}
        </button>
      </form>
    </template>
  </div>
</template>

<style scoped>
.gift {
  display: grid;
  gap: var(--space-2);
  justify-items: start;
  margin-top: var(--space-2);
}

.state {
  margin: 0;
  font-size: 0.8125rem;
}

.form {
  display: grid;
  gap: var(--space-1);
  justify-items: start;
}

.form > label {
  font-size: 0.8125rem;
  font-weight: 650;
}

.form .field {
  max-width: 11rem;
}
</style>
