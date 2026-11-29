<script setup lang="ts">
import { UI_LANGS } from '@glimr/shared'
import { useI18n } from 'vue-i18n'
import { setLang } from '../i18n'

/** compact: the language codes (FR, EN) side by side in one pill, for the desktop bar. */
defineProps<{ compact?: boolean }>()
const { t, locale } = useI18n()
</script>

<template>
  <div
    role="group"
    :aria-label="t('lang.label')"
    class="lang-switcher"
    :data-compact="compact || undefined"
  >
    <button
      v-for="lang in UI_LANGS"
      :key="lang"
      type="button"
      class="button"
      :lang="lang"
      :aria-pressed="locale === lang"
      @click="setLang(lang)"
    >
      <template v-if="compact">
        {{ lang.toUpperCase() }}
        <span class="visually-hidden">{{ t(`lang.${lang}`) }}</span>
      </template>
      <template v-else>{{ t(`lang.${lang}`) }}</template>
    </button>
  </div>
</template>

<style scoped>
.lang-switcher {
  display: flex;
  gap: var(--space-2);
}

.lang-switcher .button {
  flex: 1;
  padding-inline: var(--space-3);
}

/* Compact: one pill 44 px tall, the two codes inside. */
.lang-switcher[data-compact] {
  gap: 0;
  padding: 3px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
}

.lang-switcher[data-compact] .button {
  min-width: 2.5rem;
  min-height: 2.25rem;
  padding: 0 var(--space-2);
  border-color: transparent;
  border-radius: var(--radius-pill);
  background: transparent;
  font-size: 0.875rem;
  font-weight: 700;
}

/* Selected language: filled, not color alone (aria-pressed is announced). */
.button[aria-pressed='true'],
.lang-switcher[data-compact] .button[aria-pressed='true'] {
  border-color: var(--color-text);
  background: var(--color-text);
  color: var(--color-surface);
}
</style>
