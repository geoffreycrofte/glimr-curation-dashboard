<script setup lang="ts">
/**
 * Pricing page: the options sold on top of the offers that sell them (Pro by default), with
 * what one unit brings and its price per month and per year.
 */
import { ADDON_KEYS, type Addon, type PublicPlan } from '@glimr/shared'
import { useQuery } from '@pinia/colada'
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '../lib/api'
import Icon from './Icon.vue'

const props = defineProps<{ plans: PublicPlan[] }>()
const { t, n } = useI18n()
const id = useId()
const { data: catalog } = useQuery({ key: ['public-addons'], query: api.publicAddons })

const addons = computed(() =>
  ADDON_KEYS.map((key) => catalog.value?.find((a) => a.key === key)).filter(
    (a): a is Addon => !!a && (a.price_month_eur !== null || a.price_year_eur !== null),
  ),
)
const sold = computed(() => props.plans.some((p) => p.addons_allowed))
const eur = (value: number) =>
  n(value, { style: 'currency', currency: 'EUR', maximumFractionDigits: value % 1 ? 2 : 0 })
const tokens = (value: number) => n(value, { notation: 'compact', maximumFractionDigits: 1 })

function lines(addon: Addon): string[] {
  const out: string[] = []
  if (addon.topics) out.push(t('pricing.topics', addon.topics))
  if (addon.social_accounts) out.push(t('pricing.accounts', addon.social_accounts))
  if (addon.monthly_tokens) out.push(t('pricing.tokens', { tokens: tokens(addon.monthly_tokens) }))
  if (addon.monthly_searches) out.push(t('pricing.searches', addon.monthly_searches))
  if (addon.monthly_images) out.push(t('pricing.images', addon.monthly_images))
  if (addon.members) out.push(t('addons.contents.extra_member'))
  return out
}
</script>

<template>
  <section v-if="sold && addons.length" class="addons" :aria-labelledby="`${id}-title`">
    <header class="head">
      <h2 :id="`${id}-title`">{{ t('pricing.addons.title') }}</h2>
      <p class="lead">{{ t('pricing.addons.intro') }}</p>
    </header>
    <ul class="list">
      <li v-for="addon in addons" :key="addon.key" class="card addon">
        <h3 class="name">{{ t(`addons.names.${addon.key}`) }}</h3>
        <p class="price">
          <span v-if="addon.price_month_eur !== null" class="amount">
            {{ t('pricing.addons.perMonth', { price: eur(addon.price_month_eur) }) }}
          </span>
          <span v-if="addon.price_year_eur !== null" class="note">
            {{ t('pricing.addons.perYear', { price: eur(addon.price_year_eur) }) }}
          </span>
        </p>
        <ul class="features">
          <li v-for="line in lines(addon)" :key="line">
            <Icon name="check" :size="18" class="check" />
            <span>{{ line }}</span>
          </li>
        </ul>
        <p class="note">{{ t('pricing.addons.max', { n: addon.max_quantity }) }}</p>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.addons {
  display: grid;
  gap: var(--space-5);
}

.head {
  display: grid;
  justify-items: center;
  gap: var(--space-2);
  text-align: center;
}

.head h2 {
  margin: 0;
}

.lead {
  max-width: 44rem;
  margin: 0;
}

.list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(18rem, 100%), 1fr));
  gap: var(--space-5);
  margin: 0;
  padding: 0;
  list-style: none;
}

.addon {
  display: grid;
  align-content: start;
  gap: var(--space-3);
  padding: var(--space-5);
}

.name {
  margin: 0;
  font-size: 1.25rem;
}

.price {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0 var(--space-2);
  margin: 0;
}

.amount {
  font-family: var(--font-display);
  font-size: 1.5rem;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
}

.note {
  margin: 0;
  color: var(--color-text-muted);
  font-size: 0.875rem;
}

.features {
  display: grid;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.features li {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
}

.check {
  flex: none;
  margin-top: 0.15em;
  color: var(--color-accent-text);
}
</style>
