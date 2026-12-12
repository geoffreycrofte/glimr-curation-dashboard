<script setup lang="ts">
import { useMutation, useQuery } from '@pinia/colada'
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import buttonImage from '../assets/connect-with-zernio-secondary-md.svg'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import Icon from './Icon.vue'

/**
 * The official "Connect with Zernio" button (docs.zernio.com/oauth/button, secondary
 * variant: dark, readable on light and dark backgrounds). Zernio's brand rules fix its
 * wording, in English, and its look: the image is theirs, served from Glimr.
 */
const props = defineProps<{ workspaceId: string; reconnect?: boolean }>()
const { t } = useI18n()

const { data } = useQuery({
  key: () => ['zernio-oauth', props.workspaceId],
  query: () => api.zernioOAuth(props.workspaceId),
})
const message = ref('')

const { mutate: start, isLoading: starting } = useMutation({
  mutation: () => api.startZernioOAuth(props.workspaceId),
  onSuccess({ url }) {
    message.value = ''
    window.location.assign(url)
  },
  onError(err) {
    message.value = describeError(err.message, t).text
  },
})
</script>

<template>
  <div v-if="data?.available" class="zernio-connect">
    <p class="hint">
      {{
        reconnect ? t('connections.zernioOAuth.reconnectHint') : t('connections.zernioOAuth.hint')
      }}
    </p>
    <button
      type="button"
      class="zernio-button"
      lang="en"
      :aria-busy="starting"
      :disabled="starting"
      @click="start()"
    >
      <img :src="buttonImage" alt="Connect with Zernio" width="205" height="44" />
    </button>
    <p v-if="message" class="notice notice-inline" data-tone="danger" role="alert">
      <Icon name="alert-circle" />
      <span>{{ message }}</span>
    </p>
    <p class="or">{{ t('connections.zernioOAuth.or') }}</p>
  </div>
</template>

<style scoped>
.zernio-connect {
  display: grid;
  gap: var(--space-3);
  justify-items: start;
}

.zernio-connect .hint {
  margin: 0;
}

/* The image is the whole button: no frame of ours around it, only the focus ring. */
.zernio-button {
  padding: 0;
  border: 0;
  background: none;
  cursor: pointer;
  line-height: 0;
}

.zernio-button img {
  display: block;
}

.zernio-button:disabled {
  cursor: progress;
  opacity: 0.7;
}

.or {
  margin: 0;
  color: var(--color-text-muted);
}
</style>
