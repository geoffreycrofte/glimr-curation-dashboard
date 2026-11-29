import type { SupabaseClient } from '@supabase/supabase-js'
import { MEDIA_BUCKET, supabaseComposeStore } from '../compose/store'
import type { ImageStore } from './jobs'

/** Jobs only: `db` uses the secret key. */
export function supabaseImageStore(db: SupabaseClient): ImageStore {
  const compose = supabaseComposeStore(db)
  return {
    composition: compose.composition,
    updateComposition: compose.updateComposition,
    mediaBytes: compose.mediaBytes,
    monthCostUsd: compose.monthCostUsd,
    key: compose.key,
    missingKeyError: compose.missingKeyError,
    logUsage: compose.logUsage,

    async imageStatus(compositionId) {
      const { data, error } = await db
        .from('compositions')
        .select('image_status')
        .eq('id', compositionId)
        .maybeSingle<{ image_status: string }>()
      if (error) throw error
      return data?.image_status ?? null
    },

    async postBodies(compositionId) {
      const { data, error } = await db
        .from('posts')
        .select('channel, lang, body')
        .eq('composition_id', compositionId)
        .order('created_at')
      if (error) throw error
      return data ?? []
    },

    async uploadMedia(path, bytes, mime) {
      const { error } = await db.storage
        .from(MEDIA_BUCKET)
        .upload(path, bytes, { contentType: mime, upsert: false })
      if (error) throw error
    },

    async removeFile(path) {
      await db.storage.from(MEDIA_BUCKET).remove([path])
    },

    async insertMedia(media) {
      const { data: last, error: lastError } = await db
        .from('composition_media')
        .select('position')
        .eq('composition_id', media.composition_id)
        .order('position', { ascending: false })
        .limit(1)
        .maybeSingle<{ position: number }>()
      if (lastError) throw lastError
      const { data, error } = await db
        .from('composition_media')
        .insert({ ...media, position: (last?.position ?? -1) + 1 })
        .select('id')
        .single<{ id: string }>()
      if (error) throw error
      return data.id
    },
  }
}
