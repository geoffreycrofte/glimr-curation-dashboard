import { addDays, nextFreeSlot, zonedDay } from '@glimr/shared'
import { useQuery } from '@pinia/colada'
import { computed, toValue, type MaybeRefOrGetter } from 'vue'
import { useI18n } from 'vue-i18n'
import { api } from './api'
import { useNow } from './now'
import { zonedTime } from './zoned'

/**
 * The slot "schedule on the next slot" would give the item, worked out as the API does:
 * the item's own slot when it is already on the queue, else the topic's next free one.
 * Null when the queue is paused or full, or while the topic or its queue load.
 */
export function useNextSlot(
  topicId: MaybeRefOrGetter<string>,
  publishAt: MaybeRefOrGetter<string | null | undefined>,
) {
  const now = useNow()
  const { data: topic } = useQuery({
    key: () => ['topic', toValue(topicId)],
    query: () => api.topic(toValue(topicId)),
  })
  const { data: queue } = useQuery({
    key: () => ['queue', toValue(topicId)],
    query: () => api.queue(toValue(topicId)),
  })
  const timezone = computed(() => topic.value?.config.schedule.timezone)
  const slot = computed<Date | null>(() => {
    const own = toValue(publishAt)
    if (own && Date.parse(own) > now.value.getTime()) return new Date(own)
    if (!topic.value || !queue.value) return null
    const taken = queue.value
      .map((q) => q.publish_at)
      .filter((at) => Date.parse(at) >= now.value.getTime())
    return nextFreeSlot(topic.value.config.schedule, taken, now.value)
  })

  const { t, d } = useI18n()
  /** "aujourd’hui à 16:00", "demain à 16:00", else "le 24 déc. 2026 à 16:00" (topic's zone). */
  const phrase = computed(() => {
    const at = slot.value
    const zone = timezone.value
    if (!at || !zone) return null
    const time = zonedTime(at, zone)
    const day = zonedDay(at, zone)
    const today = zonedDay(now.value, zone)
    if (day === today) return t('diffusion.slotToday', { time })
    if (day === addDays(today, 1)) return t('diffusion.slotTomorrow', { time })
    return t('diffusion.slotOn', { date: d(at, { dateStyle: 'medium', timeZone: zone }), time })
  })
  return { slot, phrase }
}
