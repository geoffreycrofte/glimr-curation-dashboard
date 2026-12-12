<script setup lang="ts">
import { useQueryCache } from '@pinia/colada'
import { onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { toast } from '../lib/toast'
import { useWorkspace } from '../lib/workspace'
import Icon from '../components/Icon.vue'

/**
 * Back from Zernio's consent screen: hands the code over to the API, then waits for the
 * job that exchanges it. Done, the person lands on the Zernio card of Connections.
 */
const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const queryCache = useQueryCache()
const { workspaceId } = useWorkspace()

const failure = ref('')
const one = (value: unknown) => (typeof value === 'string' ? value : undefined)
const params = {
  state: one(route.query.state) ?? '',
  code: one(route.query.code),
  error: one(route.query.error),
  iss: one(route.query.iss),
}
// The code is single-use: out of the address bar and the history once read.
void router.replace({ name: 'zernio-callback' })

let timer: ReturnType<typeof setTimeout> | undefined
let tries = 0
onBeforeUnmount(() => clearTimeout(timer))

async function poll(id: string, state: string) {
  try {
    const status = await api.zernioOAuthStatus(id, state)
    if (status.status === 'done') {
      await queryCache.invalidateQueries({ key: ['credentials', id] })
      toast(t('connections.zernioOAuth.connected'))
      await router.replace({ name: 'connections', query: { key: 'zernio' } })
      return
    }
    if (status.status === 'failed') {
      failure.value = describeError(status.error ?? 'unexpected', t).text
      return
    }
  } catch (err) {
    failure.value = describeError((err as Error).message, t).text
    return
  }
  // The exchange takes a few seconds; past a minute, something went wrong.
  if (++tries > 40) failure.value = describeError('provider_error:zernio', t).text
  else timer = setTimeout(() => poll(id, state), 1500)
}

let sent = false
watch(
  workspaceId,
  async (id) => {
    if (!id || sent) return
    sent = true
    if (!params.state) {
      failure.value = describeError('zernio_oauth_expired', t).text
      return
    }
    try {
      const { state } = await api.finishZernioOAuth(id, params)
      await poll(id, state)
    } catch (err) {
      failure.value = describeError((err as Error).message, t).text
    }
  },
  { immediate: true },
)
</script>

<template>
  <div class="zernio-callback">
    <h1 tabindex="-1">{{ t('connections.zernioOAuth.title') }}</h1>
    <template v-if="failure">
      <p class="notice notice-inline" data-tone="danger" role="alert">
        <Icon name="alert-circle" />
        <span>{{ failure }}</span>
      </p>
      <p>
        <RouterLink :to="{ name: 'connections', query: { key: 'zernio' } }">
          {{ t('connections.zernioOAuth.back') }}
        </RouterLink>
      </p>
    </template>
    <p v-else role="status">{{ t('connections.zernioOAuth.exchanging') }}</p>
  </div>
</template>

<style scoped>
.zernio-callback {
  max-width: var(--width-content);
}
</style>
