import { errorCode, isEmailAddress, parseTopicConfig, type NewsletterProvider } from '@glimr/shared'
import type { SupabaseClient } from '@supabase/supabase-js'
import { USER_AGENT } from '../lib/fetch-text'
import { BREVO_API } from './brevo'
import { SENDFOX_API } from './sendfox'

export type SignupResult = { ok: true } | { ok: false; error: string; invalidCredential?: boolean }

export interface SignupRequest {
  email: string
  listId: number
}

async function post(url: string, init: RequestInit): Promise<Response | null> {
  try {
    return await fetch(url, {
      ...init,
      method: 'POST',
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT, ...init.headers },
      signal: AbortSignal.timeout(30_000),
    })
  } catch {
    return null
  }
}

function failure(res: Response | null, provider: NewsletterProvider): SignupResult {
  if (!res) return { ok: false, error: errorCode('provider_error', provider) }
  if (res.status === 401 || res.status === 403)
    return { ok: false, error: errorCode('invalid_credential', provider), invalidCredential: true }
  if (res.status === 429) return { ok: false, error: errorCode('rate_limited', provider) }
  if (res.status >= 500) return { ok: false, error: errorCode('provider_error', provider) }
  return { ok: false, error: errorCode('provider_response', provider) }
}

/**
 * Brevo, with double opt-in (checked 2026-12-05 on developers.brevo.com, "Create Contact
 * via DOI"): Brevo sends the confirmation template, and adds the address to the list once
 * the person clicks; then sends them to `redirectionUrl`.
 */
export async function brevoSignup(
  apiKey: string,
  request: SignupRequest & { templateId: number; redirectionUrl: string },
): Promise<SignupResult> {
  const res = await post(`${BREVO_API}/contacts/doubleOptinConfirmation`, {
    headers: { 'api-key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: request.email,
      includeListIds: [request.listId],
      templateId: request.templateId,
      redirectionUrl: request.redirectionUrl,
    }),
  })
  if (res?.ok) return { ok: true }
  return failure(res, 'brevo')
}

/**
 * SendFox (checked 2026-12-05 on help.sendfox.com, "Endpoints"): POST /contacts creates
 * the contact, or updates it, and adds it to the lists given as lists[]. An existing
 * contact keeps its status: someone who unsubscribed is not put back. SendFox documents
 * no confirmation email for this call.
 */
export async function sendfoxSignup(token: string, request: SignupRequest): Promise<SignupResult> {
  const body = new URLSearchParams({ email: request.email })
  body.append('lists[]', String(request.listId))
  const res = await post(`${SENDFOX_API}/contacts`, {
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  })
  if (res?.ok) return { ok: true }
  return failure(res, 'sendfox')
}

interface SignupRow {
  id: string
  topic_id: string
  lang: string
  email: string
  topic: { workspace_id: string; page_slug: string | null; config: unknown }
}

export interface SignupDeps {
  brevo: typeof brevoSignup
  sendfox: typeof sendfoxSignup
}

/**
 * Job: adds the address of one sign-up to the list of its language. `db` uses the secret
 * key. `pageRoot` is the page's address (Brevo sends the person back there once confirmed).
 */
export async function runPageSignup(
  db: SupabaseClient,
  signupId: string,
  pageRoot: string,
  deps: SignupDeps = { brevo: brevoSignup, sendfox: sendfoxSignup },
): Promise<string> {
  // Claimed once: a second message for the same sign-up finds it already taken.
  const { data: row, error } = await db
    .from('page_signups')
    .update({ status: 'processing' })
    .eq('id', signupId)
    .eq('status', 'pending')
    .select('id, topic_id, lang, email, topic:topics!inner (workspace_id, page_slug, config)')
    .maybeSingle<SignupRow>()
  if (error) throw error
  if (!row) return 'skipped'
  const finish = async (fields: { status: 'done' | 'failed'; error?: string | null }) => {
    const { error: updateError } = await db
      .from('page_signups')
      .update({ error: null, ...fields })
      .eq('id', row.id)
    if (updateError) throw updateError
    return fields.status === 'done' ? 'done' : (fields.error ?? 'failed')
  }

  const config = parseTopicConfig(row.topic.config)
  const provider = config.newsletter.provider
  const listId = config.newsletter.lists[row.lang]
  if (!listId || !isEmailAddress(row.email))
    return finish({ status: 'failed', error: errorCode('newsletter_not_configured', row.lang) })

  const { data: keys, error: keysError } = await db.rpc('workspace_credentials_for_jobs', {
    p_workspace_id: row.topic.workspace_id,
  })
  if (keysError) throw keysError
  const key = ((keys ?? []) as { provider: string; secret: string }[]).find(
    (k) => k.provider === provider,
  )?.secret
  if (!key) return finish({ status: 'failed', error: errorCode('missing_credential', provider) })

  let result: SignupResult
  if (provider === 'brevo') {
    const templateId = config.page.brevo_doi_template_id
    if (!templateId) return finish({ status: 'failed', error: 'doi_template_missing' })
    result = await deps.brevo(key, {
      email: row.email,
      listId,
      templateId,
      redirectionUrl: `${pageRoot}/${row.lang}?signup=confirmed#signup`,
    })
  } else {
    result = await deps.sendfox(key, { email: row.email, listId })
  }
  if (result.ok) return finish({ status: 'done' })
  if (result.invalidCredential) {
    const { error: credError } = await db
      .from('workspace_credentials')
      .update({
        status: 'invalid',
        status_detail: 'rejected_during_signup',
        checked_at: new Date().toISOString(),
      })
      .eq('workspace_id', row.topic.workspace_id)
      .eq('provider', provider)
    if (credError) throw credError
  }
  return finish({ status: 'failed', error: result.error })
}

const DAY = 86_400_000

/**
 * Hourly: sign-ups done are kept a day (the same address is not sent twice in a row),
 * failed ones 30 days (the members see them), stuck ones two days. Then deleted.
 */
export async function purgePageSignups(db: SupabaseClient, now = Date.now()): Promise<void> {
  const before = (days: number) => new Date(now - days * DAY).toISOString()
  for (const [statuses, days] of [
    [['done'], 1],
    [['pending', 'processing'], 2],
    [['failed'], 30],
  ] as const) {
    const { error } = await db
      .from('page_signups')
      .delete()
      .in('status', statuses)
      .lt('created_at', before(days))
    if (error) throw error
  }
}
