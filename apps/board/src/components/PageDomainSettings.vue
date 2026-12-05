<script setup lang="ts">
/**
 * Custom domain of the newsletter page (Pro): the person types news.example.com, adds the
 * records Glimr shows at their DNS host, and the page answers there once Cloudflare has
 * validated the domain and issued its certificate.
 */
import { CUSTOM_DOMAIN_TARGET, isCustomHostname, planFeatures } from '@glimr/shared'
import { useMutation, useQuery } from '@pinia/colada'
import { computed, onUnmounted, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api, type TopicWithConfig } from '../lib/api'
import { describeError } from '../lib/errors'
import { useWorkspace } from '../lib/workspace'

const props = defineProps<{ topic: TopicWithConfig }>()
const { t, d } = useI18n()
const id = useId()
const { workspaceId } = useWorkspace()

const { data: plan } = useQuery({
  key: () => ['workspace-plan', workspaceId.value ?? ''],
  query: () => api.workspacePlan(workspaceId.value!),
  enabled: () => !!workspaceId.value,
})
const allowed = computed(() => planFeatures(plan.value?.plan).custom_domain)

const { data: domain, refetch } = useQuery({
  key: () => ['page-domain', props.topic.id],
  query: () => api.pageDomain(props.topic.id),
  enabled: () => allowed.value,
})
const hostname = ref('')
watch(domain, (value) => (hostname.value ||= value?.hostname ?? ''), { immediate: true })
const valid = computed(() => isCustomHostname(hostname.value.trim().toLowerCase()))

// While Cloudflare works (records, certificate), the state is read again every 20 s.
let timer: ReturnType<typeof setInterval> | undefined
watch(
  () => domain.value?.status,
  (status) => {
    clearInterval(timer)
    if (status === 'pending' || status === 'removing') timer = setInterval(() => refetch(), 20_000)
  },
  { immediate: true },
)
onUnmounted(() => clearInterval(timer))

const message = ref('')
const isError = ref(false)
function done(text: string) {
  isError.value = false
  message.value = text
  setTimeout(() => refetch(), 2_000)
}
function fail(err: Error) {
  isError.value = true
  message.value = describeError(err.message, t).text
}
const { mutate: save, isLoading: saving } = useMutation({
  mutation: () => api.setPageDomain(props.topic.id, hostname.value.trim().toLowerCase()),
  onSuccess: () => done(t('settings.page.domainSaved')),
  onError: fail,
})
const { mutate: check, isLoading: checking } = useMutation({
  mutation: () => api.checkPageDomain(props.topic.id),
  onSuccess: () => done(t('settings.page.domainChecking')),
  onError: fail,
})
const { mutate: remove, isLoading: removing } = useMutation({
  mutation: () => api.removePageDomain(props.topic.id),
  onSuccess: () => {
    hostname.value = ''
    done(t('settings.page.domainRemoved'))
  },
  onError: fail,
})

const TONES = {
  pending: 'accent',
  active: 'success',
  failed: 'danger',
  removing: undefined,
} as const
</script>

<template>
  <section class="section-card" :aria-labelledby="`${id}-title`">
    <h2 :id="`${id}-title`" class="section-title">{{ t('settings.page.domain') }}</h2>
    <template v-if="allowed">
      <p class="hint">{{ t('settings.page.domainIntro', { target: CUSTOM_DOMAIN_TARGET }) }}</p>
      <form class="domain-form" @submit.prevent="save()">
        <div class="form-row">
          <label :for="`${id}-host`">{{ t('settings.page.domainLabel') }}</label>
          <input
            :id="`${id}-host`"
            v-model.trim="hostname"
            class="field"
            type="text"
            inputmode="url"
            spellcheck="false"
            autocapitalize="off"
            placeholder="news.example.com"
            :aria-invalid="(hostname && !valid) || undefined"
            :aria-describedby="`${id}-host-hint`"
          />
          <p :id="`${id}-host-hint`" class="hint">{{ t('settings.page.domainHint') }}</p>
        </div>
        <div class="actions">
          <button type="submit" class="button" :disabled="saving || !valid">
            {{ domain ? t('settings.page.domainChange') : t('settings.page.domainAdd') }}
          </button>
        </div>
      </form>

      <div v-if="domain" class="state">
        <p>
          <span class="badge" data-dot :data-tone="TONES[domain.status]">
            {{ t(`settings.page.domainStatus.${domain.status}`) }}
          </span>
          <span v-if="domain.checked_at" class="hint">
            {{
              t('settings.page.domainCheckedAt', {
                date: d(new Date(domain.checked_at), { dateStyle: 'medium', timeStyle: 'short' }),
              })
            }}
          </span>
        </p>
        <p v-if="domain.error" class="notice" data-tone="danger">
          {{ describeError(domain.error, t).text }}
        </p>
        <template v-if="domain.status !== 'active' && domain.records.length">
          <p>{{ t('settings.page.domainRecords') }}</p>
          <div class="table-wrap">
            <table class="records">
              <caption class="visually-hidden">
                {{
                  t('settings.page.domainRecordsCaption')
                }}
              </caption>
              <thead>
                <tr>
                  <th scope="col">{{ t('settings.page.recordType') }}</th>
                  <th scope="col">{{ t('settings.page.recordName') }}</th>
                  <th scope="col">{{ t('settings.page.recordValue') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="r in domain.records" :key="`${r.type}-${r.name}`">
                  <td>{{ r.type }}</td>
                  <td>
                    <code>{{ r.name }}</code>
                  </td>
                  <td>
                    <code>{{ r.value }}</code>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p class="hint">{{ t('settings.page.domainDelay') }}</p>
        </template>
        <p v-if="domain.status === 'active'">
          <a :href="`https://${domain.hostname}`" target="_blank" rel="noopener">{{
            domain.hostname
          }}</a>
        </p>
        <div class="actions">
          <button
            v-if="domain.status !== 'removing'"
            type="button"
            class="button"
            data-variant="ghost"
            :disabled="checking"
            @click="check()"
          >
            {{ t('settings.page.domainCheck') }}
          </button>
          <button
            v-if="domain.status !== 'removing'"
            type="button"
            class="button"
            data-variant="ghost"
            :disabled="removing"
            @click="remove()"
          >
            {{ t('settings.page.domainRemove') }}
          </button>
        </div>
      </div>
      <p role="status" :class="{ error: isError }">{{ message }}</p>
    </template>
    <p v-else class="notice">
      {{ t('settings.page.domainLocked') }}
      <RouterLink :to="{ name: 'profile', query: { tab: 'workspace', offer: 'open' } }">
        {{ t('settings.page.seeOffers') }}
      </RouterLink>
    </p>
  </section>
</template>

<style scoped>
.section-card p {
  margin: 0;
}

.domain-form,
.state {
  display: grid;
  gap: var(--space-3);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.state > p:first-child {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
}

.table-wrap {
  overflow-x: auto;
}

.records {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9375rem;
}

.records th,
.records td {
  padding: var(--space-2) var(--space-3);
  border-bottom: 1px solid var(--color-border);
  text-align: start;
  vertical-align: top;
}

.records code {
  word-break: break-all;
}
</style>
