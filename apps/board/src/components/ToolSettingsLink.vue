<script setup lang="ts">
/**
 * Gear beside a tool's heading: that tool's own settings (sources, sorting, limits…).
 * Grouped with the heading so it reads as "settings of this".
 */
import { useI18n } from 'vue-i18n'
import { SCOPE_ROUTES } from '../lib/settings-scope'
import Icon from './Icon.vue'

defineProps<{ topicId: string; tool: 'curation' | 'engagement' | 'compose' }>()
const { t } = useI18n()
</script>

<template>
  <RouterLink
    class="icon-button gear"
    :to="{ name: SCOPE_ROUTES[tool], params: { topicId } }"
    :aria-label="t(`settings.toolLinks.${tool}`)"
    :title="t(`settings.toolLinks.${tool}`)"
  >
    <Icon name="settings" :size="22" />
  </RouterLink>
</template>

<style scoped>
.gear {
  width: 2.75rem;
  height: 2.75rem;
}
</style>
