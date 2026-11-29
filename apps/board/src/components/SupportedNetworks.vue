<script setup lang="ts">
/**
 * The networks Glimr publishes to, with their logo and name (public pages: how it works,
 * pricing), and how a missing one can be added. The list is the drafting channels, so a
 * new network shows up here once Glimr writes for it.
 */
import { DRAFT_CHANNELS } from '@glimr/shared'
import { useI18n } from 'vue-i18n'
import Icon from './Icon.vue'

defineProps<{ headingLevel?: 2 | 3 }>()
const { t } = useI18n()
</script>

<template>
  <section class="supported-networks" aria-labelledby="supported-networks-title">
    <component :is="`h${headingLevel ?? 2}`" id="supported-networks-title" class="networks-title">
      {{ t('public.networks.title') }}
    </component>
    <p class="networks-lead">{{ t('public.networks.lead') }}</p>
    <ul class="networks-list">
      <li v-for="channel in DRAFT_CHANNELS" :key="channel" class="network">
        <Icon :name="channel" :size="22" />
        <span>{{ t(`draft.channels.${channel}`) }}</span>
      </li>
    </ul>
    <p class="networks-more">
      <Icon name="sparkles" :size="18" />
      <span>{{ t('public.networks.more') }}</span>
    </p>
  </section>
</template>

<style scoped>
.supported-networks {
  display: grid;
  justify-items: center;
  gap: var(--space-4);
  text-align: center;
}

.networks-title {
  margin: 0;
  font-size: clamp(1.5rem, 3vw, 2rem);
}

.networks-lead,
.networks-more {
  max-width: 44rem;
  margin: 0;
}

.networks-list {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}

.network {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 2.75rem;
  padding: var(--space-2) var(--space-4);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  background: var(--color-surface);
  font-weight: 650;
}

.networks-more {
  display: inline-flex;
  align-items: flex-start;
  gap: var(--space-2);
  color: var(--color-text-muted);
  text-align: start;
}

.networks-more .icon {
  flex: none;
  margin-top: 0.2em;
  color: var(--color-accent-text);
}
</style>
