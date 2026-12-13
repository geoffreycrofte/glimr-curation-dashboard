<script setup lang="ts">
/** A feature the workspace's offer does not include: says which offer has it, and where to change. */
import { useI18n } from 'vue-i18n'
import Icon from './Icon.vue'

defineProps<{ feature: 'newsletter' | 'conversations' | 'mcp' }>()
const { t } = useI18n()
</script>

<template>
  <p class="notice plan-lock" role="note">
    <Icon name="crown" />
    <span>
      {{ t(`errors.planFeatures.${feature}`) }}
      <RouterLink :to="{ name: 'profile', query: { tab: 'workspace', offer: 'open' } }">
        {{ t('plans.seeOffers') }}
      </RouterLink>
    </span>
  </p>
</template>

<style scoped>
.plan-lock {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
}
</style>
