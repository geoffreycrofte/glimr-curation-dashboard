<script setup lang="ts">
/**
 * The note of the person who validates an item (topic setting ai.item_notes): instructions
 * for its texts and their own view, which the summaries and posts end with. Optional.
 */
import { ITEM_NOTE_MAX } from '@glimr/shared'
import { useId } from 'vue'
import { useI18n } from 'vue-i18n'

defineProps<{ rows?: number }>()
const note = defineModel<string>({ required: true })
const { t } = useI18n()
const id = useId()
</script>

<template>
  <div class="note-field">
    <label :for="`${id}-note`">{{ t('itemNote.label') }}</label>
    <textarea
      :id="`${id}-note`"
      v-model="note"
      class="field"
      :rows="rows ?? 3"
      :maxlength="ITEM_NOTE_MAX"
      :placeholder="t('itemNote.placeholder')"
      :aria-describedby="`${id}-hint`"
    ></textarea>
    <p :id="`${id}-hint`" class="hint">{{ t('itemNote.hint') }}</p>
  </div>
</template>

<style scoped>
.note-field {
  display: grid;
  gap: var(--space-2);
}

.note-field label {
  font-weight: 700;
}

.note-field .hint {
  margin: 0;
}
</style>
