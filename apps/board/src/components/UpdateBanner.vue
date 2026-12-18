<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { reloadApp, updateAvailable } from '../lib/app-update'
import Icon from './Icon.vue'

const { t } = useI18n()
const dismissed = ref(false)
const reloading = ref(false)

function reload() {
  reloading.value = true
  void reloadApp()
}
</script>

<template>
  <!-- Always in the page so that screen readers announce the message when it appears. -->
  <div aria-live="polite">
    <div
      v-if="updateAvailable && !dismissed"
      class="notice notice-inline update-banner"
      role="group"
      :aria-label="t('appUpdate.label')"
    >
      <Icon name="refresh" />
      <p>{{ t('appUpdate.text') }}</p>
      <div class="actions">
        <button
          type="button"
          class="button"
          data-variant="primary"
          data-size="small"
          :disabled="reloading"
          @click="reload"
        >
          {{ reloading ? t('appUpdate.reloading') : t('appUpdate.reload') }}
        </button>
        <button type="button" class="button" data-size="small" @click="dismissed = true">
          {{ t('appUpdate.later') }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.update-banner {
  flex-wrap: wrap;
  align-items: center;
  margin-bottom: var(--space-5);
}

.update-banner p {
  flex: 1 1 16rem;
  margin: 0;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
</style>
