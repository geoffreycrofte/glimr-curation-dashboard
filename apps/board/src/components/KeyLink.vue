<script setup lang="ts">
/**
 * The way to the key a feature lacks: a link to its card in Connections, which opens and
 * scrolls into view there. The browser's Back button comes back here.
 */
import type { Provider } from '@glimr/shared'
import { useI18n } from 'vue-i18n'

defineProps<{ provider: Provider }>()
const { t } = useI18n()
</script>

<template>
  <RouterLink :to="{ name: 'connections', query: { key: provider } }" class="key-link">
    {{ t('errors.setKey', { provider: t(`connections.providers.${provider}.name`) }) }}
  </RouterLink>
</template>
