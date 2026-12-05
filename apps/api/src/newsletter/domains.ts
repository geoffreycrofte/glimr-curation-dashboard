import {
  CUSTOM_DOMAIN_TARGET,
  GLIMR_ZONE,
  type DnsRecord,
  type PageDomainStatus,
} from '@glimr/shared'
import type { SupabaseClient } from '@supabase/supabase-js'
import { USER_AGENT } from '../lib/fetch-text'

/**
 * Cloudflare for SaaS (checked 2026-12-06 on developers.cloudflare.com): custom hostnames
 * of Glimr's zone. A token with "Zone: Read" (to find the zone) and "SSL and Certificates:
 * Edit" on glimr.cc. The certificate is validated over HTTP once the CNAME is in place.
 */
export const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4'

interface CloudflareAnswer<T> {
  success?: boolean
  result?: T
  errors?: { code?: number; message?: string }[]
}

async function call<T>(
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; body: CloudflareAnswer<T> } | null> {
  try {
    const res = await fetch(`${CLOUDFLARE_API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
        ...init.headers,
      },
      signal: AbortSignal.timeout(30_000),
    })
    return { status: res.status, body: (await res.json().catch(() => ({}))) as CloudflareAnswer<T> }
  } catch {
    return null
  }
}

/** Checks Glimr's token by finding its zone: the zone id is kept with the key. */
export async function checkCloudflareKey(token: string) {
  const res = await call<{ id: string; name: string }[]>(
    token,
    `/zones?name=${encodeURIComponent(GLIMR_ZONE)}`,
  )
  if (!res) return { status: 'unchecked' as const, detail: 'provider_unreachable' }
  if (res.status === 401 || res.status === 403)
    return { status: 'invalid' as const, detail: 'invalid_key' }
  const zone = res.body.result?.find((z) => z.name === GLIMR_ZONE)
  if (!res.body.success || !zone) return { status: 'invalid' as const, detail: 'zone_not_found' }
  return { status: 'ok' as const, detail: null, meta: { zone_id: zone.id } }
}

export interface CustomHostname {
  id: string
  hostname: string
  status: string
  ssl?: { status?: string; validation_errors?: { message?: string }[] }
  ownership_verification?: { type?: string; name?: string; value?: string }
}

/** What the person adds at their DNS host: the CNAME, and the TXT that proves ownership. */
export function dnsRecords(hostname: string, custom: CustomHostname | null): DnsRecord[] {
  const records: DnsRecord[] = [{ type: 'CNAME', name: hostname, value: CUSTOM_DOMAIN_TARGET }]
  const own = custom?.ownership_verification
  if (own?.name && own.value) records.push({ type: 'TXT', name: own.name, value: own.value })
  return records
}

/** Active once Cloudflare validated the hostname and deployed its certificate. */
export function domainStatus(custom: CustomHostname): PageDomainStatus {
  if (custom.status === 'active' && custom.ssl?.status === 'active') return 'active'
  if (/blocked|timed_out|failed/.test(`${custom.status} ${custom.ssl?.status ?? ''}`))
    return 'failed'
  return 'pending'
}

export interface CloudflareHostnames {
  create(hostname: string): Promise<CustomHostname | 'error'>
  get(id: string): Promise<CustomHostname | 'gone' | 'error'>
  remove(id: string): Promise<'ok' | 'error'>
}

export function cloudflareHostnames(token: string, zoneId: string): CloudflareHostnames {
  const base = `/zones/${zoneId}/custom_hostnames`
  return {
    async create(hostname) {
      const res = await call<CustomHostname>(token, base, {
        method: 'POST',
        body: JSON.stringify({ hostname, ssl: { method: 'http', type: 'dv' } }),
      })
      return res?.body.success && res.body.result ? res.body.result : 'error'
    },
    async get(id) {
      const res = await call<CustomHostname>(token, `${base}/${id}`)
      if (res?.status === 404) return 'gone'
      return res?.body.success && res.body.result ? res.body.result : 'error'
    },
    async remove(id) {
      const res = await call<{ id: string }>(token, `${base}/${id}`, { method: 'DELETE' })
      return res && (res.body.success || res.status === 404) ? 'ok' : 'error'
    },
  }
}

interface DomainRow {
  topic_id: string
  hostname: string
  status: PageDomainStatus
  cloudflare_id: string | null
}

/** Glimr's Cloudflare client, or null while the key (and its zone) is not set. */
export async function glimrHostnames(db: SupabaseClient): Promise<CloudflareHostnames | null> {
  const [{ data: keys, error }, { data: meta, error: metaError }] = await Promise.all([
    db.rpc('platform_credentials_for_jobs'),
    db.from('platform_credentials').select('meta').eq('provider', 'cloudflare').maybeSingle(),
  ])
  if (error) throw error
  if (metaError) throw metaError
  const token = ((keys ?? []) as { provider: string; secret: string }[]).find(
    (k) => k.provider === 'cloudflare',
  )?.secret
  const zoneId = (meta?.meta as { zone_id?: string } | null)?.zone_id
  return token && zoneId ? cloudflareHostnames(token, zoneId) : null
}

/**
 * Job: brings a topic's custom domain in line with Cloudflare. Creates the hostname, reads
 * its state (records to add, certificate), or deletes it. `deleteId`: an old hostname to
 * remove first (the domain was changed). `db` uses the secret key.
 */
export async function runPageDomain(
  db: SupabaseClient,
  topicId: string,
  deleteId?: string | null,
  hostnames?: CloudflareHostnames | null,
): Promise<string> {
  const cloudflare = hostnames === undefined ? await glimrHostnames(db) : hostnames
  if (deleteId && cloudflare) await cloudflare.remove(deleteId)

  const { data: row, error } = await db
    .from('page_domains')
    .select('topic_id, hostname, status, cloudflare_id')
    .eq('topic_id', topicId)
    .maybeSingle<DomainRow>()
  if (error) throw error
  if (!row) return 'none'
  const save = async (fields: Record<string, unknown>) => {
    const { error: updateError } = await db
      .from('page_domains')
      .update({ ...fields, checked_at: new Date().toISOString() })
      .eq('topic_id', topicId)
      .eq('hostname', row.hostname)
    if (updateError) throw updateError
  }

  if (!cloudflare) {
    if (row.status === 'removing') {
      // Nothing was created at Cloudflare without a key: the row can go.
      if (!row.cloudflare_id) await db.from('page_domains').delete().eq('topic_id', topicId)
      return 'no_key'
    }
    await save({ error: 'domain_unavailable', records: dnsRecords(row.hostname, null) })
    return 'no_key'
  }

  if (row.status === 'removing') {
    if (row.cloudflare_id && (await cloudflare.remove(row.cloudflare_id)) === 'error') {
      await save({ error: 'provider_error:cloudflare' })
      return 'error'
    }
    const { error: deleteError } = await db.from('page_domains').delete().eq('topic_id', topicId)
    if (deleteError) throw deleteError
    return 'removed'
  }

  let custom: CustomHostname | 'gone' | 'error' = row.cloudflare_id
    ? await cloudflare.get(row.cloudflare_id)
    : 'gone'
  if (custom === 'gone') custom = await cloudflare.create(row.hostname)
  if (custom === 'error') {
    await save({ error: 'provider_error:cloudflare' })
    return 'error'
  }
  const status = domainStatus(custom)
  await save({
    cloudflare_id: custom.id,
    status,
    records: dnsRecords(row.hostname, custom),
    error: status === 'failed' ? 'domain_failed' : null,
  })
  return status
}

/** Hourly: domains waiting for their records or certificate are checked again. */
export async function checkPendingDomains(db: SupabaseClient): Promise<number> {
  const { data, error } = await db
    .from('page_domains')
    .select('topic_id')
    .in('status', ['pending', 'removing'])
    .limit(50)
  if (error) throw error
  if (!data.length) return 0
  const cloudflare = await glimrHostnames(db)
  for (const { topic_id } of data) await runPageDomain(db, topic_id as string, null, cloudflare)
  return data.length
}
