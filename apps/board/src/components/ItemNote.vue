<script setup lang="ts">
/**
 * The note of a validated item, on its page: changed afterwards, then saved alone or saved
 * and drafted again, so the texts follow it (texts edited by hand are kept).
 */
import { useMutation, useQueryCache } from '@pinia/colada'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { toast } from '../lib/toast'
import NoteField from './NoteField.vue'

const props = defineProps<{
  topicId: string
  itemId: string
  note: string | null
  /** A drafting is running: rewriting waits for it. */
  drafting: boolean
}>()
const { t } = useI18n()
const queryCache = useQueryCache()

const text = ref(props.note ?? '')
watch(
  () => props.note,
  (note) => (text.value = note ?? ''),
)
const changed = computed(() => text.value.trim() !== (props.note ?? '').trim())
const error = ref('')

const { mutate: save, isLoading: saving } = useMutation({
  mutation: async (redraft: boolean) => {
    if (changed.value) await api.setNote(props.topicId, props.itemId, text.value.trim() || null)
    if (redraft) await api.requestDraft(props.topicId, props.itemId)
  },
  async onSuccess(_, redraft) {
    error.value = ''
    toast(t(redraft ? 'itemNote.savedRedraft' : 'itemNote.saved'))
    await queryCache.invalidateQueries({ key: ['item', props.topicId, props.itemId] })
    await queryCache.invalidateQueries({ key: ['items', props.topicId] })
  },
  onError(err) {
    error.value = describeError(err.message, t).text
  },
})
</script>

<template>
  <section class="block item-note" aria-labelledby="item-note-title">
    <h2 id="item-note-title">{{ t('itemNote.title') }}</h2>
    <form class="note-form" @submit.prevent="save(true)">
      <NoteField v-model="text" />
      <div class="note-actions">
        <button type="submit" class="button" :disabled="saving || drafting || !changed">
          {{ t('itemNote.saveRedraft') }}
        </button>
        <button type="button" class="button" :disabled="saving || !changed" @click="save(false)">
          {{ t('itemNote.save') }}
        </button>
      </div>
      <p class="hint">{{ t('itemNote.redraftHint') }}</p>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
    </form>
  </section>
</template>

<style scoped>
.item-note h2 {
  margin: 0;
}

.note-form {
  display: grid;
  gap: var(--space-3);
  max-width: 44rem;
}

.note-form p {
  margin: 0;
}

.note-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-3);
}
</style>
