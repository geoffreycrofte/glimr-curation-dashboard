<script setup lang="ts">
/**
 * Admin space: the add-ons sold on top of an offer (which offers sell them is set on each
 * offer). What one unit adds, the units one workspace may buy, the prices and their Stripe
 * price ids (one recurring price per period, billed per unit).
 */
import type { AddonKey } from '@glimr/shared'
import { useQuery, useQueryCache } from '@pinia/colada'
import { reactive, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api, type AdminAddon } from '../../lib/api'
import { describeError } from '../../lib/errors'
import { toast } from '../../lib/toast'
import PriceCheckButton from './PriceCheckButton.vue'

const { t } = useI18n()
const id = useId()
const queryCache = useQueryCache()

const { data: addons } = useQuery({ key: ['admin', 'addons'], query: api.adminAddons })

const NUMBERS = [
  'topics',
  'social_accounts',
  'members',
  'monthly_tokens',
  'monthly_searches',
  'monthly_images',
  'max_quantity',
] as const
type Fields = Record<(typeof NUMBERS)[number], number> &
  Record<'price_month_eur' | 'price_year_eur', number | ''> & {
    stripe_price_month: string
    stripe_price_year: string
  }
const fields = reactive<Partial<Record<AddonKey, Fields>>>({})
watch(
  addons,
  (list) => {
    for (const a of list ?? []) {
      fields[a.key] = {
        topics: a.topics,
        social_accounts: a.social_accounts,
        members: a.members,
        monthly_tokens: a.monthly_tokens,
        monthly_searches: a.monthly_searches,
        monthly_images: a.monthly_images,
        max_quantity: a.max_quantity,
        price_month_eur: a.price_month_eur ?? '',
        price_year_eur: a.price_year_eur ?? '',
        stripe_price_month: a.stripe_price_month ?? '',
        stripe_price_year: a.stripe_price_year ?? '',
      }
    }
  },
  { immediate: true },
)

const payable = (a: AdminAddon) =>
  (a.price_month_eur === null || !!a.stripe_price_month) &&
  (a.price_year_eur === null || !!a.stripe_price_year)

const saving = ref<AddonKey | null>(null)
async function save(key: AddonKey) {
  const f = fields[key]
  if (!f) return
  const price = (v: number | '') => (v === '' ? null : Number(v))
  saving.value = key
  try {
    await api.adminUpdateAddon(key, {
      ...Object.fromEntries(NUMBERS.map((k) => [k, Number(f[k]) || 0])),
      max_quantity: Math.max(1, Number(f.max_quantity) || 1),
      price_month_eur: price(f.price_month_eur),
      price_year_eur: price(f.price_year_eur),
      stripe_price_month: f.stripe_price_month.trim(),
      stripe_price_year: f.stripe_price_year.trim(),
    } as Omit<AdminAddon, 'key' | 'updated_at'>)
    toast(t('admin.addons.saved', { name: t(`addons.names.${key}`) }))
    await queryCache.invalidateQueries({ key: ['admin', 'addons'] })
  } catch (err) {
    toast(describeError((err as Error).message, t).text)
  } finally {
    saving.value = null
  }
}
</script>

<template>
  <section class="section-card block" :aria-labelledby="`${id}-title`">
    <h2 :id="`${id}-title`" class="section-title">{{ t('admin.addons.title') }}</h2>
    <p class="hint">{{ t('admin.addons.intro') }}</p>
    <ul class="addons">
      <li v-for="a in addons ?? []" :key="a.key">
        <form v-if="fields[a.key]" class="addon" @submit.prevent="save(a.key)">
          <header class="addon-head">
            <h3 :id="`${id}-${a.key}`">{{ t(`addons.names.${a.key}`) }}</h3>
            <span class="badge" data-dot :data-tone="payable(a) ? 'success' : 'danger'">
              {{ payable(a) ? t('admin.plans.payable') : t('admin.plans.notPayable') }}
            </span>
          </header>
          <div class="groups">
            <div class="group" role="group" :aria-labelledby="`${id}-${a.key}-unit`">
              <h4 :id="`${id}-${a.key}-unit`" class="group-title">
                {{ t('admin.addons.perUnit') }}
              </h4>
              <div v-for="k in NUMBERS" :key="k" class="form-row">
                <label :for="`${id}-${a.key}-${k}`">{{ t(`admin.addons.fields.${k}`) }}</label>
                <input
                  :id="`${id}-${a.key}-${k}`"
                  v-model.number="fields[a.key]![k]"
                  class="field"
                  type="number"
                  :min="k === 'max_quantity' ? 1 : 0"
                  step="1"
                  required
                />
              </div>
            </div>
            <div class="group" role="group" :aria-labelledby="`${id}-${a.key}-prices`">
              <h4 :id="`${id}-${a.key}-prices`" class="group-title">
                {{ t('admin.plans.groups.prices') }}
              </h4>
              <div class="form-row">
                <label :for="`${id}-${a.key}-pm`">{{ t('admin.plans.perMonthShort') }}</label>
                <input
                  :id="`${id}-${a.key}-pm`"
                  v-model.number="fields[a.key]!.price_month_eur"
                  class="field"
                  type="number"
                  min="0"
                  step="0.01"
                />
              </div>
              <div class="form-row">
                <label :for="`${id}-${a.key}-py`">{{ t('admin.plans.perYearShort') }}</label>
                <input
                  :id="`${id}-${a.key}-py`"
                  v-model.number="fields[a.key]!.price_year_eur"
                  class="field"
                  type="number"
                  min="0"
                  step="0.01"
                />
              </div>
            </div>
            <div class="group" role="group" :aria-labelledby="`${id}-${a.key}-stripe`">
              <h4 :id="`${id}-${a.key}-stripe`" class="group-title">
                {{ t('admin.plans.groups.stripe') }}
              </h4>
              <div class="form-row">
                <label :for="`${id}-${a.key}-spm`">{{ t('admin.plans.perMonthShort') }}</label>
                <input
                  :id="`${id}-${a.key}-spm`"
                  v-model="fields[a.key]!.stripe_price_month"
                  class="field mono"
                  type="text"
                  pattern="price_[A-Za-z0-9]+"
                  placeholder="price_…"
                  spellcheck="false"
                  :aria-describedby="`${id}-stripe`"
                />
                <PriceCheckButton
                  :price="fields[a.key]!.stripe_price_month"
                  :describedby="`${id}-check`"
                />
              </div>
              <div class="form-row">
                <label :for="`${id}-${a.key}-spy`">{{ t('admin.plans.perYearShort') }}</label>
                <input
                  :id="`${id}-${a.key}-spy`"
                  v-model="fields[a.key]!.stripe_price_year"
                  class="field mono"
                  type="text"
                  pattern="price_[A-Za-z0-9]+"
                  placeholder="price_…"
                  spellcheck="false"
                  :aria-describedby="`${id}-stripe`"
                />
                <PriceCheckButton
                  :price="fields[a.key]!.stripe_price_year"
                  :describedby="`${id}-check`"
                />
              </div>
            </div>
          </div>
          <div class="addon-actions">
            <button
              type="submit"
              class="button"
              data-variant="primary"
              data-size="small"
              :disabled="saving === a.key"
              :aria-describedby="`${id}-${a.key}`"
            >
              {{ t('common.save') }}
            </button>
          </div>
        </form>
      </li>
    </ul>
    <p :id="`${id}-stripe`" class="hint">{{ t('admin.addons.stripeHint') }}</p>
    <p :id="`${id}-check`" class="hint">{{ t('admin.priceCheck.hint') }}</p>
  </section>
</template>

<style scoped>
.addons {
  display: grid;
  gap: var(--space-4);
  margin: 0;
  padding: 0;
  list-style: none;
}

.addon {
  display: grid;
  gap: var(--space-4);
  padding: var(--space-4) var(--space-5);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-lg);
  background: var(--color-bg);
}

.addon-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-1) var(--space-3);
  padding-bottom: var(--space-3);
  border-bottom: 1px solid var(--color-border-subtle);
}

.addon-head h3 {
  margin: 0;
  font-size: 1.25rem;
}

.addon-head .badge {
  margin-inline-start: auto;
}

.groups {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(11rem, 100%), 1fr));
  gap: var(--space-4) var(--space-6);
}

.group {
  display: grid;
  align-content: start;
  gap: var(--space-3);
}

.group-title {
  margin: 0;
  color: var(--color-text-muted);
  font-family: var(--font-sans);
  font-size: 0.8125rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.group .field {
  width: 100%;
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.9375rem;
}

.addon-actions {
  display: flex;
  justify-content: flex-end;
}

p {
  margin: 0;
}
</style>
