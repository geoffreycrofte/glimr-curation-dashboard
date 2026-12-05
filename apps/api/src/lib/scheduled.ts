import type { AppEnv } from '../env'

/** Validated items of a topic with a post waiting for its slot ("Scheduled" on the board). */
export async function scheduledItemIds(
  db: AppEnv['Variables']['db'],
  topicId: string,
): Promise<string[]> {
  const { data, error } = await db
    .from('posts')
    .select('item_id')
    .eq('topic_id', topicId)
    .eq('status', 'scheduled')
  if (error) throw error
  return [...new Set(data.map((p: { item_id: string }) => p.item_id))]
}
