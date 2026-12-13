import { errorCode } from '@glimr/shared'
import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Why a job has no key for a service. On a plan where Glimr provides the AI and the search,
 * a missing key means the month's token quota (or Glimr's own cap) is used up, not a key to
 * set in Connexions. `db` must use the secret key (jobs only).
 */
export async function missingKeyError(
  db: SupabaseClient,
  workspaceId: string,
  provider: string,
): Promise<string> {
  if (provider === 'anthropic' || provider === 'exa' || provider === 'google') {
    const { data, error } = await db.rpc('workspace_provided_status_for_jobs', {
      p_workspace_id: workspaceId,
    })
    if (error) throw error
    const status = (
      data as { provided: boolean; available: boolean; searches_available: boolean }[] | null
    )?.[0]
    if (status?.provided) {
      // The tokens left, but not the month's searches: say which quota ran out.
      if (provider === 'exa' && status.available && !status.searches_available)
        return 'search_quota_reached'
      return 'token_quota_reached'
    }
  }
  return errorCode('missing_credential', provider)
}
