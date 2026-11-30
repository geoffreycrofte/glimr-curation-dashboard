import type { Router } from 'vue-router'
import { api } from './api'

/**
 * Starts a composition (Création) from an idea of the topic: a page (news item,
 * conversation) becomes its chosen source in links mode; an idea without a page (a
 * recurring question) is written from the notes. Opens the new draft.
 */
export async function startComposition(
  router: Router,
  topicId: string,
  idea: { title: string; url?: string; notes?: string },
) {
  const subject = idea.title.slice(0, 300)
  const created = await api.createComposition(
    topicId,
    idea.url
      ? {
          subject,
          mode: 'links',
          notes: idea.notes ?? '',
          link: idea.url,
          sources: [{ url: idea.url, title: subject, selected: true }],
        }
      : { subject, mode: 'notes', notes: idea.notes ?? '' },
  )
  await router.push({ name: 'composition', params: { topicId, compositionId: created.id } })
}
