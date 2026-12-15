<script setup lang="ts">
/**
 * Add-ons of a paying workspace (Pro by default): more topics, more people, billed per unit
 * on the same subscription. The owner sets the units wanted and confirms; Stripe invoices the
 * prorated difference at once. Removing a unit the workspace uses is refused (API).
 */
import {
  ADDON_KEYS,
  addonBelowUsage,
  addonQuantities,
  type Addon,
  type AddonKey,
  type WorkspacePlan,
} from '@glimr/shared'
import { useQuery, useQueryCache } from '@pinia/colada'
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '../lib/api'
import { goToBilling } from '../lib/billing'
import { describeError } from '../lib/errors'
import { toast } from '../lib/toast'
import Icon from './Icon.vue'

const props = defineProps<{ workspaceId: string; plan: WorkspacePlan; isOwner: boolean }>()
const { t, n } = useI18n()
const id = useId()
const queryCache = useQueryCache()

const { data: catalog } = useQuery({ key: ['public-addons'], query: api.publicAddons })

const current = computed(() => addonQuantities(props.plan.addons))
const wanted = ref<Record<AddonKey, number>>({ ...current.value })
watch(current, (value) => (wanted.value = { ...value }))

const addons = computed(() =>
  ADDON_KEYS.map((key) => catalog.value?.find((a) => a.key === key)).filter((a): a is Addon => !!a),
)
const interval = computed(() => props.plan.billing_interval ?? 'month')
const eur = (value: number) =>
  n(value, { style: 'currency', currency: 'EUR', maximumFractionDigits: value % 1 ? 2 : 0 })
const tokens = (value: number) => n(value, { notation: 'compact', maximumFractionDigits: 1 })
const unitPrice = (addon: Addon) =>
  interval.value === 'year' ? addon.price_year_eur : addon.price_month_eur

/** What one unit brings, in a short line. */
function contents(addon: Addon): string {
  if (addon.key === 'extra_member') return t('addons.contents.extra_member')
  return t('addons.contents.extra_topic', {
    accounts: addon.social_accounts,
    tokens: tokens(addon.monthly_tokens),
    searches: addon.monthly_searches,
    images: addon.monthly_images,
  })
}

const changed = computed(() => ADDON_KEYS.some((k) => wanted.value[k] !== current.value[k]))
const total = computed(() =>
  addons.value.reduce((sum, a) => sum + (unitPrice(a) ?? 0) * wanted.value[a.key], 0),
)
/** Removing a topic or a seat in use: said before the request. */
const below = computed(() => addonBelowUsage(props.plan, addons.value, wanted.value))
/** Can buy: an offer that sells add-ons, a subscription in order, and the owner's hand. */
const canBuy = computed(
  () =>
    props.isOwner &&
    props.plan.addons_allowed &&
    props.plan.subscribed &&
    props.plan.billing_status === 'active',
)

function step(key: AddonKey, delta: number, max: number) {
  wanted.value[key] = Math.min(max, Math.max(0, wanted.value[key] + delta))
}

const busy = ref(false)
const error = ref<string | null>(null)
async function save() {
  if (below.value || !changed.value) return
  busy.value = true
  error.value = null
  const failed = await goToBilling(props.workspaceId, {
    kind: 'addons',
    addons: { ...wanted.value },
    return_path: '/profile?tab=workspace',
  })
  busy.value = false
  if (failed) {
    error.value = describeError(failed, t).text
    return
  }
  toast(t('addons.saved'))
  await queryCache.invalidateQueries({ key: ['workspace-plan', props.workspaceId] })
}
</script>

<template>
  <section
    v-if="plan.addons_allowed && addons.length"
    class="addons"
    :aria-labelledby="`${id}-title`"
  >
    <h3 :id="`${id}-title`" class="addons-title">{{ t('addons.title') }}</h3>
    <p class="hint">{{ t('addons.intro') }}</p>
    <p v-if="!plan.subscribed" class="hint">{{ t('addons.afterSubscribing') }}</p>

    <ul class="list">
      <li v-for="addon in addons" :key="addon.key" class="addon">
        <div class="addon-text">
          <p :id="`${id}-${addon.key}`" class="addon-name">{{ t(`addons.names.${addon.key}`) }}</p>
          <p class="hint">{{ contents(addon) }}</p>
          <p v-if="unitPrice(addon) !== null" class="hint">
            {{
              t(`addons.unitPrice.${interval}`, {
                price: eur(unitPrice(addon)!),
              })
            }}
          </p>
        </div>
        <div v-if="canBuy" class="stepper" role="group" :aria-labelledby="`${id}-${addon.key}`">
          <button
            type="button"
            class="icon-button"
            data-size="small"
            :disabled="busy || wanted[addon.key] === 0"
            :aria-label="t('addons.less', { name: t(`addons.names.${addon.key}`) })"
            @click="step(addon.key, -1, addon.max_quantity)"
          >
            <Icon name="minus" :size="16" />
          </button>
          <output class="quantity" aria-live="polite">{{ wanted[addon.key] }}</output>
          <button
            type="button"
            class="icon-button"
            data-size="small"
            :disabled="busy || wanted[addon.key] >= addon.max_quantity"
            :aria-label="t('addons.more', { name: t(`addons.names.${addon.key}`) })"
            @click="step(addon.key, 1, addon.max_quantity)"
          >
            <Icon name="plus" :size="16" />
          </button>
        </div>
        <p v-else-if="current[addon.key]" class="quantity-text">
          {{ t('addons.owned', current[addon.key]) }}
        </p>
      </li>
    </ul>

    <template v-if="canBuy">
      <p v-if="below" class="notice notice-inline" data-tone="danger" role="alert">
        <Icon name="alert-circle" />
        <span>{{ t(`addons.below.${below}`) }}</span>
      </p>
      <p class="total">
        {{ t(`addons.total.${interval}`, { price: eur(total) }) }}
      </p>
      <p class="hint">{{ t('addons.proration') }}</p>
      <div class="actions">
        <button
          type="button"
          class="button"
          data-variant="primary"
          data-size="small"
          :disabled="busy || !changed || !!below"
          @click="save"
        >
          {{ busy ? t('addons.saving') : t('addons.save') }}
        </button>
      </div>
      <p v-if="error" class="notice notice-inline" data-tone="danger" role="alert">
        <Icon name="alert-circle" />
        <span>{{ error }}</span>
      </p>
    </template>
  </section>
</template>

<style scoped>
.addons {
  display: grid;
  gap: var(--space-2);
  margin-top: var(--space-3);
  padding-top: var(--space-3);
  border-top: 1px solid var(--color-border-subtle);
}

.addons p {
  margin: 0;
}

.addons-title {
  margin: 0;
  font-size: 1.0625rem;
}

.list {
  display: grid;
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}

.addon {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2) var(--space-4);
}

.addon-text {
  display: grid;
  gap: var(--space-1);
  flex: 1 1 16rem;
}

.addon-name {
  font-weight: 650;
}

.stepper {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
}

.quantity {
  min-width: 2ch;
  font-weight: 750;
  font-variant-numeric: tabular-nums;
  text-align: center;
}

.total {
  font-weight: 650;
}

.actions {
  display: flex;
  gap: var(--space-3);
}
</style>
