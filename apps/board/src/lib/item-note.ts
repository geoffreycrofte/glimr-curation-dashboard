import { useMutation, useQueryCache } from '@pinia/colada'
import { ref, toValue, type MaybeRefOrGetter } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from './api'
import { describeError } from './errors'
import { toast } from './toast'

/**
 * Saves the note of a validated item afterwards (item page, card menu), then drafts again
 * if asked, so the texts follow it (texts edited by hand are kept).
 */
export function useSaveNote(topicId: MaybeRefOrGetter<string>, itemId: MaybeRefOrGetter<string>) {
  const { t } = useI18n()
  const queryCache = useQueryCache()
  const error = ref('')
  const { mutateAsync, isLoading } = useMutation({
    mutation: async (vars: { note: string | null; changed: boolean; redraft: boolean }) => {
      if (vars.changed) await api.setNote(toValue(topicId), toValue(itemId), vars.note)
      if (vars.redraft) await api.requestDraft(toValue(topicId), toValue(itemId))
    },
    async onSuccess(_, vars) {
      error.value = ''
      toast(t(vars.redraft ? 'itemNote.savedRedraft' : 'itemNote.saved'))
      await queryCache.invalidateQueries({ key: ['item', toValue(topicId), toValue(itemId)] })
      await queryCache.invalidateQueries({ key: ['items', toValue(topicId)] })
    },
    onError(err) {
      error.value = describeError(err.message, t).text
    },
  })
  /** Resolves true once saved. */
  async function save(note: string, previous: string | null, redraft: boolean) {
    const value = note.trim() || null
    try {
      await mutateAsync({ note: value, changed: value !== (previous ?? null), redraft })
      return true
    } catch {
      return false
    }
  }
  return { save, saving: isLoading, error }
}
