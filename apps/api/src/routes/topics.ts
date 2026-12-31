import {
  canTransition,
  domainSchema,
  isExcludedUrl,
  normalizeAccount,
  canonicalLang,
  extractPageTitle,
  newFeedKey,
  ITEM_TOPIC_STATUSES,
  normalizeUrl,
  parseTopicConfig,
  slugify,
  isReferencePath,
  safeParseTopicConfig,
  kindSchema,
  topicConfigSchema,
  TOPIC_MODULES,
  type TopicModule,
  ITEM_NOTE_MAX,
  SOURCE_TEXT_MAX,
  FIRST_COMMENT_MAX,
  SOURCE_TEXT_MIN,
  type ItemTopicStatus,
  communityOf,
  isPageSlug,
  isCustomHostname,
  type ConversationMeta,
} from '@glimr/shared'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import type { AppEnv } from '../env'
import { fetchText } from '../lib/fetch-text'
import { checkKind, kindKey } from '../lib/kinds'
import { rewriteRequestSchema } from '../rewrite/prompt'
import { REPLY_MAX_CHARS } from '../engagement/reply'
import { parseJson } from '../lib/validation'
import { scheduledItemIds } from '../lib/scheduled'

const TOPIC_COLUMNS = 'id, workspace_id, slug, name_fr, name_en, active, monthly_budget_usd'

const listQuery = z.object({
  status: z.enum(ITEM_TOPIC_STATUSES).default('new'),
  /** Board of the curation tool (default) or conversations of the engagement tool. */
  module: z.enum(TOPIC_MODULES).default('curation'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
})

interface ConversationRow {
  item_id: string
  topic_id: string
  status: ItemTopicStatus
  relevance_score: number | null
  triage_reason: string | null
  engagement_decision: string | null
  engagement_angle: string | null
  engagement_risk: string | null
  reply_draft: string | null
  reply_status: string
  reply_error: string | null
  replied_at: string | null
  item: {
    canonical_url: string
    title: string
    fetched_content: string | null
    source_lang: string | null
    published_at: string | null
    discovered_at: string
    meta: Record<string, unknown> | null
  }
}

/** Status and/or kind of an item in a topic. */
const itemPatch = z
  .object({
    status: z.enum(ITEM_TOPIC_STATUSES),
    kind: kindKey.nullable(),
    /** Empty or blank: no note. */
    note: z
      .string()
      .trim()
      .max(ITEM_NOTE_MAX)
      .nullable()
      .transform((note) => note || null),
  })
  .partial()
  .refine(
    (body) => body.status !== undefined || body.kind !== undefined || body.note !== undefined,
    { message: 'Nothing to change' },
  )

/**
 * New list of the topic kinds. A removed kind is replaced, on the items and sources
 * that use it, by the kind given in `replacements` (null: no kind).
 */
const kindsBody = z.object({
  kinds: z.array(kindSchema).min(1).max(20),
  replacements: z.record(z.string(), kindKey.nullable()).default({}),
})

/** Top-level keys of the topic config are replaced as a whole, then the result is validated. */
const configPatch = z.record(z.string(), z.unknown())

/** Excluding a site, optionally from an item of the board ("Reject" > "Exclude this site"). */
const excludeBody = z.object({ domain: domainSchema, item_id: z.uuid().optional() })

const feedBody = z.object({ enabled: z.boolean(), regenerate: z.boolean().default(false) })

const topicName = z.string().trim().min(1).max(100)
const topicPatch = z
  .object({
    monthly_budget_usd: z.number().min(0).max(10_000),
    name_fr: topicName,
    name_en: topicName,
    /** false pauses the topic: nothing is collected, sorted, drafted by itself or published. */
    active: z.boolean(),
  })
  .partial()

/**
 * A new topic, as reviewed at the end of the onboarding: its names, budget and first
 * settings (any part of a topic config; the rest keeps its default), and what the person
 * asked for that Glimr does not do yet (another network, a coming tool).
 */
const newTopicBody = z.object({
  workspace_id: z.uuid(),
  name_fr: topicName,
  /** One name is enough: the other one defaults to it. */
  name_en: topicName.optional(),
  monthly_budget_usd: z.number().min(0).max(10_000).default(10),
  config: z.record(z.string(), z.unknown()).default({}),
  requests: z
    .array(
      z.object({
        kind: z.enum(['network', 'feature']),
        subject: z.string().trim().min(1).max(60),
      }),
    )
    .max(5)
    .default([]),
})
const textBody = (max: number) => z.object({ text: z.string().trim().min(1).max(max) })

const DETAIL_COLUMNS =
  'item_id, topic_id, relevance_score, is_commercial, triage_reason, draft_status, draft_error, drafted_at, status, validated_at, publish_at, kind, note, ' +
  'item:items (canonical_url, title, source_lang, origin, published_at, discovered_at, fetched_content)'

/** Start of the source text shown on an item's page, to judge it before validating. */
const DETAIL_EXCERPT_CHARS = 1200

const POST_COLUMNS =
  'id, channel, lang, body, first_comment, status, edited_by_human, scheduled_at, sent_at, published_url, last_error, claimed_at'

const manualItemBody = z.object({
  url: z.url({ protocol: /^https?$/ }),
  title: z.string().trim().max(500).optional(),
  kind: kindKey.nullable().default(null),
  status: z.enum(['new', 'validated']).default('validated'),
})

/** Items of the topic with at least one post waiting for its slot (RLS applies). */
export const topics = new Hono<AppEnv>()
  .get('/', async (c) => {
    const { data, error } = await c.var.db.from('topics').select(TOPIC_COLUMNS).order('created_at')
    if (error) throw error
    return c.json(data)
  })

  /** RLS: only a member of the workspace can create a topic in it. */
  .post('/', async (c) => {
    const body = await parseJson(newTopicBody, c.req.raw)
    const parsed = safeParseTopicConfig(body.config)
    if (!parsed.success) throw new HTTPException(400, { message: z.prettifyError(parsed.error) })
    const config = parsed.data
    const nameEn = body.name_en ?? body.name_fr
    const base = slugify(nameEn) || slugify(body.name_fr) || 'topic'
    // The slug is unique per workspace: "accessibility", then "accessibility-2"…
    for (let attempt = 1; attempt <= 20; attempt++) {
      const { data, error } = await c.var.db
        .from('topics')
        .insert({
          workspace_id: body.workspace_id,
          slug: attempt === 1 ? base : `${base}-${attempt}`,
          name_fr: body.name_fr,
          name_en: nameEn,
          monthly_budget_usd: body.monthly_budget_usd,
          config,
        })
        .select(TOPIC_COLUMNS)
        .single()
      if (error?.code === '23505') continue
      if (error?.code === '42501') throw new HTTPException(403, { message: 'Not a member' })
      // The plan allows no more topics (database trigger).
      if (error?.message === 'plan_topic_limit' || error?.message === 'billing_inactive')
        throw new HTTPException(409, { message: error.message })
      if (error) throw error
      if (body.requests.length) {
        const { error: requestError } = await c.var.db.from('feature_requests').insert(
          body.requests.map((r) => ({
            workspace_id: body.workspace_id,
            topic_id: (data as { id: string }).id,
            kind: r.kind,
            subject: r.subject,
          })),
        )
        // The topic exists: a request that could not be filed does not undo it.
        if (requestError) console.warn(JSON.stringify({ feature_requests: requestError.message }))
      }
      return c.json(data, 201)
    }
    throw new HTTPException(409, { message: 'Topic slug already taken' })
  })

  .get('/:topicId', async (c) => {
    const { data, error } = await c.var.db
      .from('topics')
      .select(`${TOPIC_COLUMNS}, config, feed_key, page_slug`)
      .eq('id', c.req.param('topicId'))
      .maybeSingle()
    if (error) throw error
    if (!data) throw new HTTPException(404, { message: 'Topic not found' })
    return c.json({ ...data, config: parseTopicConfig(data.config) })
  })

  /**
   * Public feeds of the topic: on (a new random address, or a new one replacing the
   * old when `regenerate`), or off (the address stops working).
   */
  .post('/:topicId/feed', async (c) => {
    const { enabled, regenerate } = await parseJson(feedBody, c.req.raw)
    const topicId = c.req.param('topicId')
    const { data: current, error: readError } = await c.var.db
      .from('topics')
      .select('feed_key')
      .eq('id', topicId)
      .maybeSingle()
    if (readError) throw readError
    if (!current) throw new HTTPException(404, { message: 'Topic not found' })
    const feedKey = !enabled
      ? null
      : regenerate || !current.feed_key
        ? newFeedKey()
        : current.feed_key
    const { error } = await c.var.db.from('topics').update({ feed_key: feedKey }).eq('id', topicId)
    if (error) throw error
    return c.json({ feed_key: feedKey })
  })

  .patch('/:topicId', async (c) => {
    const body = await parseJson(topicPatch, c.req.raw)
    const { data, error } = await c.var.db
      .from('topics')
      .update(body)
      .eq('id', c.req.param('topicId'))
      .select(TOPIC_COLUMNS)
      .maybeSingle()
    if (error) throw error
    if (!data) throw new HTTPException(404, { message: 'Topic not found' })
    return c.json(data)
  })

  /** Spending of the current month, by operation, against the topic budget. */
  .get('/:topicId/usage', async (c) => {
    const topicId = c.req.param('topicId')
    const now = new Date()
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString()
    // What the month produced, to give a cost per post.
    const countPosts = (column: 'created_at' | 'sent_at', published: boolean) => {
      let request = c.var.db
        .from('posts')
        .select('id', { count: 'exact', head: true })
        .eq('topic_id', topicId)
        .gte(column, monthStart)
      if (published) request = request.eq('status', 'sent')
      return request
    }
    const [
      { data: topic, error: topicError },
      { data: usage, error },
      { count: drafted, error: draftedError },
      { count: published, error: publishedError },
    ] = await Promise.all([
      c.var.db.from('topics').select('monthly_budget_usd').eq('id', topicId).maybeSingle(),
      c.var.db.rpc('topic_month_usage', { p_topic_id: topicId }),
      countPosts('created_at', false),
      countPosts('sent_at', true),
    ])
    if (topicError) throw topicError
    if (error) throw error
    if (draftedError) throw draftedError
    if (publishedError) throw publishedError
    if (!topic) throw new HTTPException(404, { message: 'Topic not found' })
    const rows = (usage ?? []) as { operation: string; cost_usd: number | string; calls: number }[]
    const byOperation = rows.map((r) => ({
      operation: r.operation,
      cost_usd: Number(r.cost_usd),
      calls: Number(r.calls),
    }))
    return c.json({
      budget_usd: Number(topic.monthly_budget_usd),
      month_cost_usd: byOperation.reduce((sum, r) => sum + r.cost_usd, 0),
      by_operation: byOperation,
      posts_drafted: drafted ?? 0,
      posts_published: published ?? 0,
      /** Days of the month so far (today included, UTC) and in the whole month. */
      days_elapsed: now.getUTCDate(),
      days_in_month: new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0),
      ).getUTCDate(),
    })
  })

  /** Address of the newsletter's public page (/n/<slug>), unique across Glimr; null removes it. */
  .put('/:topicId/page-slug', async (c) => {
    const { slug } = await parseJson(z.object({ slug: z.string().trim().nullable() }), c.req.raw)
    if (slug !== null && !isPageSlug(slug))
      throw new HTTPException(400, { message: 'page_slug_invalid' })
    const { data, error } = await c.var.db
      .from('topics')
      .update({ page_slug: slug })
      .eq('id', c.req.param('topicId'))
      .select('page_slug')
      .maybeSingle()
    if (error?.code === '23505') throw new HTTPException(409, { message: 'page_slug_taken' })
    if (error) throw error
    if (!data) throw new HTTPException(404, { message: 'Topic not found' })
    return c.json(data)
  })

  /** Custom domain of the newsletter page (Pro): its state and the DNS records to add. */
  .get('/:topicId/page-domain', async (c) => {
    const { data, error } = await c.var.db
      .from('page_domains')
      .select('topic_id, hostname, status, records, error, checked_at')
      .eq('topic_id', c.req.param('topicId'))
      .maybeSingle()
    if (error) throw error
    return c.json(data)
  })

  /** Sets the domain (a new one replaces the old), then the job creates it at Cloudflare. */
  .put('/:topicId/page-domain', async (c) => {
    const { hostname } = await parseJson(z.object({ hostname: z.string().trim() }), c.req.raw)
    const host = hostname.toLowerCase().replace(/\.$/, '')
    if (!isCustomHostname(host)) throw new HTTPException(400, { message: 'domain_invalid' })
    const topicId = c.req.param('topicId')
    const { data: deleteId, error } = await c.var.db.rpc('set_page_domain', {
      p_topic_id: topicId,
      p_hostname: host,
    })
    if (error?.code === '23505') throw new HTTPException(409, { message: 'domain_taken' })
    if (error?.message === 'plan_custom_domain')
      throw new HTTPException(403, { message: 'plan_custom_domain' })
    if (error?.code === 'P0002') throw new HTTPException(404, { message: 'Topic not found' })
    if (error) throw error
    await c.env.JOBS.send({ type: 'page-domain', topicId, deleteId: deleteId as string | null })
    return c.json({ hostname: host }, 202)
  })

  /** Checks the records and the certificate again, now. */
  .post('/:topicId/page-domain/check', async (c) => {
    const topicId = c.req.param('topicId')
    const { data, error } = await c.var.db
      .from('page_domains')
      .select('topic_id')
      .eq('topic_id', topicId)
      .maybeSingle()
    if (error) throw error
    if (!data) throw new HTTPException(404, { message: 'No domain' })
    await c.env.JOBS.send({ type: 'page-domain', topicId })
    return c.body(null, 202)
  })

  .delete('/:topicId/page-domain', async (c) => {
    const topicId = c.req.param('topicId')
    const { error } = await c.var.db.rpc('remove_page_domain', { p_topic_id: topicId })
    if (error?.code === 'P0002') throw new HTTPException(404, { message: 'Topic not found' })
    if (error) throw error
    await c.env.JOBS.send({ type: 'page-domain', topicId })
    return c.body(null, 202)
  })

  .patch('/:topicId/config', async (c) => {
    const patch = await parseJson(configPatch, c.req.raw)
    // Removing a kind reassigns items and sources: PUT /kinds does it.
    if ('kinds' in patch) throw new HTTPException(400, { message: 'invalid_config' })
    const topicId = c.req.param('topicId')
    const { data: current, error: readError } = await c.var.db
      .from('topics')
      .select('config')
      .eq('id', topicId)
      .maybeSingle()
    if (readError) throw readError
    if (!current) throw new HTTPException(404, { message: 'Topic not found' })

    const next = safeParseTopicConfig({ ...(current.config as object), ...patch })
    if (!next.success) throw new HTTPException(400, { message: z.prettifyError(next.error) })
    // The reference image lives in this topic's own folder: the image job reads it with the
    // secret key, so a path elsewhere would reach another topic's files.
    const reference = next.data.image.reference_path
    if (reference && !isReferencePath(topicId, reference))
      throw new HTTPException(400, { message: 'invalid_config' })

    const { error } = await c.var.db.from('topics').update({ config: next.data }).eq('id', topicId)
    if (error) throw error
    return c.json(next.data)
  })

  .put('/:topicId/kinds', async (c) => {
    const { kinds, replacements } = await parseJson(kindsBody, c.req.raw)
    const topicId = c.req.param('topicId')
    const { data: current, error: readError } = await c.var.db
      .from('topics')
      .select('config')
      .eq('id', topicId)
      .maybeSingle()
    if (readError) throw readError
    if (!current) throw new HTTPException(404, { message: 'Topic not found' })

    const config = parseTopicConfig(current.config)
    const keys = new Set(kinds.map((k) => k.key))
    const removed = config.kinds.map((k) => k.key).filter((key) => !keys.has(key))
    for (const key of removed) {
      const target = replacements[key] ?? null
      if (target !== null && !keys.has(target))
        throw new HTTPException(400, { message: 'invalid_config' })
    }
    const next = topicConfigSchema.safeParse({
      ...config,
      kinds,
      collection: {
        ...config.collection,
        intervals_hours: Object.fromEntries(
          Object.entries(config.collection.intervals_hours).filter(([key]) => keys.has(key)),
        ),
      },
    })
    if (!next.success) throw new HTTPException(400, { message: z.prettifyError(next.error) })

    // Reassign first: a failure leaves the old list, still matching the data.
    for (const key of removed) {
      const target = replacements[key] ?? null
      const [items, sources] = await Promise.all([
        c.var.db
          .from('item_topics')
          .update({ kind: target })
          .eq('topic_id', topicId)
          .eq('kind', key),
        c.var.db
          .from('sources')
          .update({ default_kind: target })
          .eq('topic_id', topicId)
          .eq('default_kind', key),
      ])
      if (items.error) throw items.error
      if (sources.error) throw sources.error
    }
    const { error } = await c.var.db.from('topics').update({ config: next.data }).eq('id', topicId)
    if (error) throw error
    return c.json(next.data)
  })

  /**
   * Adds a site to the topic exclusions. The item it comes from, if any, and every item
   * of that site still waiting in "To sort" are rejected: the site is never cited.
   */
  .post('/:topicId/excluded-domains', async (c) => {
    const { domain, item_id } = await parseJson(excludeBody, c.req.raw)
    const topicId = c.req.param('topicId')
    const { data: topic, error: readError } = await c.var.db
      .from('topics')
      .select('config')
      .eq('id', topicId)
      .maybeSingle()
    if (readError) throw readError
    if (!topic) throw new HTTPException(404, { message: 'Topic not found' })

    const config = parseTopicConfig(topic.config)
    const excluded = config.collection.excluded_domains
    if (!excluded.includes(domain)) {
      const next = topicConfigSchema.safeParse({
        ...config,
        collection: { ...config.collection, excluded_domains: [...excluded, domain].sort() },
      })
      if (!next.success) throw new HTTPException(400, { message: z.prettifyError(next.error) })
      const { error } = await c.var.db
        .from('topics')
        .update({ config: next.data })
        .eq('id', topicId)
      if (error) throw error
    }

    const { data: rows, error: listError } = await c.var.db
      .from('item_topics')
      .select('item_id, status, item:items (canonical_url)')
      .eq('topic_id', topicId)
      .in('status', ['new', 'archived', 'validated'])
      .returns<{ item_id: string; status: ItemTopicStatus; item: { canonical_url: string } }[]>()
    if (listError) throw listError
    // The chosen item, whatever its status; the others only while they wait in "To sort".
    const toReject = (rows ?? [])
      .filter((r) =>
        r.item_id === item_id ? canTransition(r.status, 'rejected') : r.status === 'new',
      )
      .filter((r) => r.item_id === item_id || isExcludedUrl(r.item.canonical_url, [domain]))
      .map((r) => r.item_id)
    if (toReject.length) {
      const { error } = await c.var.db
        .from('item_topics')
        .update({ status: 'rejected' })
        .eq('topic_id', topicId)
        .in('item_id', toReject)
      if (error) throw error
    }
    return c.json({ domain, rejected: toReject.length })
  })

  /**
   * Excludes the author of a conversation: their posts are no longer collected, and this
   * conversation and the others of that author still to review are dismissed.
   */
  .post('/:topicId/excluded-accounts', async (c) => {
    const { item_id } = await parseJson(z.object({ item_id: z.uuid() }), c.req.raw)
    const topicId = c.req.param('topicId')
    const [{ data: topic, error: readError }, { data: rows, error: listError }] = await Promise.all(
      [
        c.var.db.from('topics').select('config').eq('id', topicId).maybeSingle(),
        c.var.db
          .from('item_topics')
          .select('item_id, status, item:items (meta)')
          .eq('topic_id', topicId)
          .eq('module', 'engagement')

          .returns<
            {
              item_id: string
              status: ItemTopicStatus
              item: { meta: { author?: string } | null }
            }[]
          >(),
      ],
    )
    if (readError) throw readError
    if (listError) throw listError
    if (!topic) throw new HTTPException(404, { message: 'Topic not found' })
    const author = rows.find((r) => r.item_id === item_id)?.item.meta?.author
    if (!author) throw new HTTPException(404, { message: 'Conversation not found' })
    const account = normalizeAccount(author)

    const config = parseTopicConfig(topic.config)
    const excluded = config.engagement.excluded_accounts
    if (!excluded.includes(account)) {
      const next = topicConfigSchema.safeParse({
        ...config,
        engagement: { ...config.engagement, excluded_accounts: [...excluded, account].sort() },
      })
      if (!next.success) throw new HTTPException(400, { message: z.prettifyError(next.error) })
      const { error } = await c.var.db
        .from('topics')
        .update({ config: next.data })
        .eq('id', topicId)
      if (error) throw error
    }
    const toReject = rows
      .filter((r) =>
        r.item_id === item_id ? canTransition(r.status, 'rejected') : r.status === 'new',
      )
      .filter((r) => r.item.meta?.author && normalizeAccount(r.item.meta.author) === account)
      .map((r) => r.item_id)
    if (toReject.length) {
      const { error } = await c.var.db
        .from('item_topics')
        .update({ status: 'rejected' })
        .eq('topic_id', topicId)
        .eq('module', 'engagement')
        .in('item_id', toReject)
      if (error) throw error
    }
    return c.json({ account, rejected: toReject.length })
  })

  .delete('/:topicId/excluded-domains/:domain', async (c) => {
    const { topicId, domain } = c.req.param()
    const { data: topic, error: readError } = await c.var.db
      .from('topics')
      .select('config')
      .eq('id', topicId)
      .maybeSingle()
    if (readError) throw readError
    if (!topic) throw new HTTPException(404, { message: 'Topic not found' })
    const config = parseTopicConfig(topic.config)
    const next = {
      ...config,
      collection: {
        ...config.collection,
        excluded_domains: config.collection.excluded_domains.filter((d) => d !== domain),
      },
    }
    const { error } = await c.var.db.from('topics').update({ config: next }).eq('id', topicId)
    if (error) throw error
    return c.body(null, 204)
  })

  /** Publication streak: weeks in a row with a post published (paused weeks do not break it). */
  .get('/:topicId/streak', async (c) => {
    const { data, error } = await c.var.db
      .rpc('topic_streak', { p_topic_id: c.req.param('topicId') })
      .maybeSingle()
    if (error?.code === '42501') throw new HTTPException(404, { message: 'Topic not found' })
    if (error) throw error
    return c.json(data ?? { weeks: 0, this_week: false, scheduled: false, paused: false })
  })

  /** Number of items per status, for the board tabs (archived items are not counted). */
  .get('/:topicId/counts', async (c) => {
    const topicId = c.req.param('topicId')
    const module = TOPIC_MODULES.find((m) => m === c.req.query('module')) ?? 'curation'
    const statuses = ITEM_TOPIC_STATUSES.filter((s) => s !== 'archived')
    // Scheduled: items with at least one post waiting for its slot (only curation publishes).
    // They are counted there and no longer under "validated", as in the lists.
    const scheduled = module === 'curation' ? await scheduledItemIds(c.var.db, topicId) : []
    const results = await Promise.all(
      statuses.map((status) => {
        const request = c.var.db
          .from('item_topics')
          .select('item_id', { count: 'exact', head: true })
          .eq('topic_id', topicId)
          .eq('module', module)
          .eq('status', status)
        // Conversations still being sorted are not listed yet (see the conversations list).
        if (module === 'engagement' && status === 'new')
          return request.not('relevance_score', 'is', null)
        return status === 'validated' && scheduled.length
          ? request.not('item_id', 'in', `(${scheduled.join(',')})`)
          : request
      }),
    )
    const counts: Partial<Record<ItemTopicStatus | 'scheduled', number>> = {}
    results.forEach(({ count, error }, index) => {
      if (error) throw error
      counts[statuses[index]!] = count ?? 0
    })
    if (module === 'curation') counts.scheduled = scheduled.length
    return c.json(counts)
  })

  /**
   * AI rewrite of a summary or a post. The request is recorded (RLS: the user can
   * access the topic and the item is in it), a job runs it; the board polls the result.
   */
  .post('/:topicId/items/:itemId/rewrites', async (c) => {
    const request = await parseJson(rewriteRequestSchema, c.req.raw)
    const { topicId, itemId } = c.req.param()
    const { data: link, error: linkError } = await c.var.db
      .from('item_topics')
      .select('item_id')
      .eq('topic_id', topicId)
      .eq('item_id', itemId)
      .maybeSingle()
    if (linkError) throw linkError
    if (!link) throw new HTTPException(404, { message: 'Item not found in this topic' })
    const { data, error } = await c.var.db
      .from('rewrites')
      .insert({ topic_id: topicId, item_id: itemId, request })
      .select('id')
      .single()
    if (error) throw error
    await c.env.JOBS.send({ type: 'rewrite', rewriteId: data.id })
    return c.json({ id: data.id }, 202)
  })

  .get('/:topicId/rewrites/:rewriteId', async (c) => {
    const { data, error } = await c.var.db
      .from('rewrites')
      .select('id, status, result, error')
      .eq('topic_id', c.req.param('topicId'))
      .eq('id', c.req.param('rewriteId'))
      .maybeSingle()
    if (error) throw error
    if (!data) throw new HTTPException(404, { message: 'Rewrite not found' })
    return c.json(data)
  })

  /** Conversations of the engagement tool, best opportunity first. */
  .get('/:topicId/conversations', async (c) => {
    const query = listQuery.safeParse(c.req.query())
    if (!query.success) throw new HTTPException(400, { message: z.prettifyError(query.error) })
    const { status, limit, offset } = query.data
    let request = c.var.db
      .from('item_topics')
      .select(
        'item_id, topic_id, status, relevance_score, triage_reason, engagement_decision, engagement_angle, engagement_risk, ' +
          'reply_draft, reply_status, reply_error, replied_at, ' +
          'item:items (canonical_url, title, fetched_content, source_lang, published_at, discovered_at, meta)',
      )
      .eq('topic_id', c.req.param('topicId'))
      .eq('module', 'engagement')
      .eq('status', status)
    // To review: only once the AI has judged it. A conversation still being sorted could be
    // archived a few seconds later and vanish from under the person (the board shows the
    // run in progress instead).
    if (status === 'new') request = request.not('relevance_score', 'is', null)
    // Replied: the latest reply first.
    if (status === 'published') request = request.order('replied_at', { ascending: false })
    const { data, error } = await request
      .order('relevance_score', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      // Items of one collection share created_at (one transaction): a unique last key keeps
      // ties in a stable order, across refreshes and pages.
      .order('item_id')
      .range(offset, offset + limit - 1)
      .returns<ConversationRow[]>()
    if (error) throw error
    return c.json(
      data.map(({ item, ...rest }) => ({
        ...rest,
        canonical_url: item.canonical_url,
        title: item.title,
        excerpt: item.fetched_content ? item.fetched_content.slice(0, 400) : null,
        source_lang: item.source_lang,
        published_at: item.published_at,
        discovered_at: item.discovered_at,
        meta: item.meta ?? {},
      })),
    )
  })

  /** Replies marked in the last 7 days, per community: the board warns past the limit. */
  .get('/:topicId/conversations/replies-week', async (c) => {
    const since = new Date(Date.now() - 7 * 86400_000).toISOString()
    const { data, error } = await c.var.db
      .from('item_topics')
      .select('item:items (meta)')
      .eq('topic_id', c.req.param('topicId'))
      .eq('module', 'engagement')
      .eq('status', 'published')
      .gte('replied_at', since)
      .returns<{ item: { meta: ConversationMeta | null } }[]>()
    if (error) throw error
    const counts: Record<string, number> = {}
    for (const row of data) {
      const community = communityOf(row.item.meta ?? {})
      counts[community] = (counts[community] ?? 0) + 1
    }
    return c.json(counts)
  })

  /**
   * A reply drafted by the AI. The function checks access (RLS helper) and marks it
   * pending; the job writes it with the secret key.
   */
  .post('/:topicId/conversations/:itemId/reply', async (c) => {
    const { topicId, itemId } = c.req.param()
    const { error } = await c.var.db.rpc('request_reply_draft', {
      p_topic_id: topicId,
      p_item_id: itemId,
    })
    if (error) {
      if (error.code === 'P0002' || error.code === '42501')
        throw new HTTPException(404, { message: 'Conversation not found' })
      throw error
    }
    await c.env.JOBS.send({ type: 'engagement-reply', topicId, itemId })
    return c.json({ reply_status: 'pending' }, 202)
  })

  /** The person's changes to the drafted reply (saved as they type). */
  .patch('/:topicId/conversations/:itemId/reply', async (c) => {
    const body = await parseJson(z.object({ text: z.string().max(REPLY_MAX_CHARS) }), c.req.raw)
    const { data, error } = await c.var.db
      .from('item_topics')
      .update({ reply_draft: body.text })
      .eq('topic_id', c.req.param('topicId'))
      .eq('item_id', c.req.param('itemId'))
      .eq('module', 'engagement')
      .select('item_id, reply_draft')
      .maybeSingle()
    if (error) throw error
    if (!data) throw new HTTPException(404, { message: 'Conversation not found' })
    return c.json(data)
  })

  .get('/:topicId/items', async (c) => {
    const query = listQuery.safeParse(c.req.query())
    if (!query.success) throw new HTTPException(400, { message: z.prettifyError(query.error) })
    const { status, limit, offset } = query.data

    const topicId = c.req.param('topicId')
    let request = c.var.db
      .from('item_topics')
      .select(
        'item_id, topic_id, relevance_score, is_commercial, triage_reason, draft_status, draft_error, status, validated_at, publish_at, kind, note, same_story_of, ' +
          'item:items (canonical_url, title, source_lang, origin, published_at, discovered_at)',
      )
      .eq('topic_id', topicId)
      .eq('module', 'curation')
      .eq('status', status)
    // Like a kanban: a scheduled item leaves "validated" for the scheduled column.
    if (status === 'validated') {
      const scheduled = await scheduledItemIds(c.var.db, topicId)
      if (scheduled.length) request = request.not('item_id', 'in', `(${scheduled.join(',')})`)
    }
    const { data, error } = await request
      .order('relevance_score', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      // Items of one collection share created_at (one transaction): a unique last key keeps
      // ties in a stable order, across refreshes and pages.
      .order('item_id')
      .range(offset, offset + limit - 1)
      .returns<({ same_story_of: string | null } & Record<string, unknown>)[]>()
    if (error) throw error
    // The same story found at triage: its title, to name it on the card.
    const ids = [...new Set(data.map((row) => row.same_story_of).filter((id) => id !== null))]
    const titles = new Map<string, string>()
    if (ids.length) {
      const { data: rows, error: titleError } = await c.var.db
        .from('items')
        .select('id, title')
        .in('id', ids)
      if (titleError) throw titleError
      for (const row of rows) titles.set(row.id, row.title)
    }
    return c.json(
      data.map(({ same_story_of, ...row }) => ({
        ...row,
        same_story:
          same_story_of && titles.has(same_story_of)
            ? { item_id: same_story_of, title: titles.get(same_story_of)! }
            : null,
      })),
    )
  })

  /**
   * Adds an article or tool by hand. Validated by default (the user chose it);
   * the AI pipeline will still classify and summarise it.
   */
  .post('/:topicId/items', async (c) => {
    const body = await parseJson(manualItemBody, c.req.raw)
    await checkKind(c.var.db, c.req.param('topicId'), body.kind)
    const canonicalUrl = normalizeUrl(body.url)

    let title = body.title
    if (!title) {
      // Best effort: a missing title falls back to the URL in the database function.
      title = await fetchText(body.url, { maxBytes: 128 * 1024 })
        .then((page) => extractPageTitle(page.text) ?? undefined)
        .catch(() => undefined)
    }

    const { data, error } = await c.var.db
      .rpc('add_manual_item', {
        p_topic_id: c.req.param('topicId'),
        p_canonical_url: canonicalUrl,
        p_title: title ?? '',
        p_kind: body.kind,
        p_status: body.status,
      })
      .single<{ item_id: string; status: ItemTopicStatus; created: boolean }>()
    if (error?.code === '42501') throw new HTTPException(404, { message: 'Topic not found' })
    if (error) throw error
    return c.json({ ...data, canonical_url: canonicalUrl, title }, data.created ? 201 : 200)
  })

  /** One item with its summaries (current workspace) and post drafts. */
  .get('/:topicId/items/:itemId', async (c) => {
    const { topicId, itemId } = c.req.param()
    const { data: row, error } = await c.var.db
      .from('item_topics')
      .select(DETAIL_COLUMNS)
      .eq('topic_id', topicId)
      .eq('item_id', itemId)
      .maybeSingle()
    if (error) throw error
    if (!row) throw new HTTPException(404, { message: 'Item not found in this topic' })
    const [{ data: summaries, error: sError }, { data: posts, error: pError }] = await Promise.all([
      c.var.db
        .from('summaries')
        .select('lang, summary, key_excerpt, source_nature, edited_by_human, model, updated_at')
        .eq('item_id', itemId)
        .order('lang'),
      c.var.db
        .from('posts')
        .select(POST_COLUMNS)
        .eq('item_id', itemId)
        .eq('topic_id', topicId)
        // Stable order: an update must not move a post (rows come back in any order).
        .order('channel')
        .order('lang'),
    ])
    if (sError) throw sError
    if (pError) throw pError
    // The stored text is long: the page gets its start only.
    const { fetched_content: content, ...item } = (
      row as unknown as { item: { fetched_content: string | null } }
    ).item
    const excerpt = content?.trim().slice(0, DETAIL_EXCERPT_CHARS).trim() || null
    return c.json({
      ...(row as unknown as Record<string, unknown>),
      item: {
        ...item,
        excerpt,
        excerpt_truncated: (content?.trim().length ?? 0) > DETAIL_EXCERPT_CHARS,
      },
      summaries,
      posts,
    })
  })

  /** Queue a new drafting (validated or published items). Edited texts are kept. */
  .post('/:topicId/items/:itemId/draft', async (c) => {
    const { topicId, itemId } = c.req.param()
    const { data: queued, error } = await c.var.db.rpc('request_draft', {
      p_topic_id: topicId,
      p_item_id: itemId,
    })
    if (error?.code === '42501') throw new HTTPException(404, { message: 'Topic not found' })
    if (error) throw error
    if (!queued) throw new HTTPException(409, { message: 'Only validated items can be drafted' })
    await c.env.JOBS.send({ type: 'draft', topicId, itemId })
    return c.json({ draft_status: 'pending' }, 202)
  })

  /**
   * Source text pasted by a person (paywalled or unreadable page): it replaces the stored
   * content of the item, then drafting runs again from it. Access is checked by the RPC.
   */
  .post('/:topicId/items/:itemId/source-text', async (c) => {
    const { topicId, itemId } = c.req.param()
    const { text } = await parseJson(
      z.object({ text: z.string().trim().min(SOURCE_TEXT_MIN).max(SOURCE_TEXT_MAX) }),
      c.req.raw,
    )
    const { data: queued, error } = await c.var.db.rpc('set_item_source_text', {
      p_topic_id: topicId,
      p_item_id: itemId,
      p_text: text,
    })
    if (error?.code === '42501') throw new HTTPException(404, { message: 'Topic not found' })
    if (error) throw error
    if (!queued) throw new HTTPException(409, { message: 'Only validated items can be drafted' })
    await c.env.JOBS.send({ type: 'draft', topicId, itemId })
    return c.json({ draft_status: 'pending' }, 202)
  })

  /** Queue the drafting of the posts the item lacks only (networks added since). */
  .post('/:topicId/items/:itemId/draft-missing', async (c) => {
    const { topicId, itemId } = c.req.param()
    const { data: queued, error } = await c.var.db.rpc('request_missing_posts', {
      p_topic_id: topicId,
      p_item_id: itemId,
    })
    if (error?.code === '42501') throw new HTTPException(404, { message: 'Topic not found' })
    if (error) throw error
    if (!queued)
      throw new HTTPException(409, { message: 'Only drafted items can get missing posts' })
    await c.env.JOBS.send({ type: 'draft', topicId, itemId })
    return c.json({ draft_status: 'pending' }, 202)
  })

  .patch('/:topicId/items/:itemId/summaries/:lang', async (c) => {
    const { itemId } = c.req.param()
    const lang = canonicalLang(c.req.param('lang'))
    if (!lang) throw new HTTPException(404, { message: 'Unknown language' })
    const { text } = await parseJson(textBody(2000), c.req.raw)
    const { data, error } = await c.var.db
      .from('summaries')
      .update({ summary: text, edited_by_human: true, updated_at: new Date().toISOString() })
      .eq('item_id', itemId)
      .eq('lang', lang)
      .select('lang, summary, key_excerpt, source_nature, edited_by_human, model, updated_at')
      .maybeSingle()
    if (error) throw error
    if (!data) throw new HTTPException(404, { message: 'Summary not found' })
    return c.json(data)
  })

  /** Drafts and scheduled posts can be edited until a job starts publishing them. */
  .patch('/:topicId/posts/:postId', async (c) => {
    const { text } = await parseJson(textBody(3000), c.req.raw)
    const { data, error } = await c.var.db
      .from('posts')
      .update({ body: text, edited_by_human: true, updated_at: new Date().toISOString() })
      .eq('topic_id', c.req.param('topicId'))
      .eq('id', c.req.param('postId'))
      .in('status', ['draft', 'scheduled', 'failed'])
      .is('claimed_at', null)
      .select(POST_COLUMNS)
      .maybeSingle()
    if (error) throw error
    if (!data) throw new HTTPException(404, { message: 'Draft not found' })
    return c.json(data)
  })

  /**
   * First comment of a LinkedIn post: null takes the default of the topic, '' turns it
   * off, any other text replaces the default. Editable until a job starts publishing.
   */
  .patch('/:topicId/posts/:postId/first-comment', async (c) => {
    const { first_comment } = await parseJson(
      z.object({ first_comment: z.string().trim().max(FIRST_COMMENT_MAX).nullable() }),
      c.req.raw,
    )
    const { data, error } = await c.var.db
      .from('posts')
      .update({ first_comment, updated_at: new Date().toISOString() })
      .eq('topic_id', c.req.param('topicId'))
      .eq('id', c.req.param('postId'))
      .eq('channel', 'linkedin')
      .in('status', ['draft', 'scheduled', 'failed'])
      .is('claimed_at', null)
      .select(POST_COLUMNS)
      .maybeSingle()
    if (error) throw error
    if (!data) throw new HTTPException(404, { message: 'Draft not found' })
    return c.json(data)
  })

  .patch('/:topicId/items/:itemId', async (c) => {
    const body = await parseJson(itemPatch, c.req.raw)
    const { topicId, itemId } = c.req.param()

    if (body.kind !== undefined) {
      await checkKind(c.var.db, topicId, body.kind)
      const { data, error } = await c.var.db
        .from('item_topics')
        .update({ kind: body.kind })
        .eq('topic_id', topicId)
        .eq('item_id', itemId)
        .select('item_id, topic_id, status, validated_at, kind')
        .maybeSingle()
      if (error) throw error
      if (!data) throw new HTTPException(404, { message: 'Item not found in this topic' })
      if (body.status === undefined && body.note === undefined) return c.json(data)
    }
    // The note goes first: a validation in the same request drafts with it.
    if (body.note !== undefined) {
      const { data, error } = await c.var.db
        .from('item_topics')
        .update({ note: body.note })
        .eq('topic_id', topicId)
        .eq('item_id', itemId)
        .select('item_id, topic_id, status, validated_at, note')
        .maybeSingle()
      if (error) throw error
      if (!data) throw new HTTPException(404, { message: 'Item not found in this topic' })
      if (body.status === undefined) return c.json(data)
    }
    const target = body.status!

    const { data: current, error: readError } = await c.var.db
      .from('item_topics')
      .select('status, module')
      .eq('topic_id', topicId)
      .eq('item_id', itemId)
      .maybeSingle<{ status: ItemTopicStatus; module: string }>()
    if (readError) throw readError
    if (!current) throw new HTTPException(404, { message: 'Item not found in this topic' })
    if (!canTransition(current.status, target, current.module as TopicModule)) {
      throw new HTTPException(409, { message: `Cannot go from ${current.status} to ${target}` })
    }

    // validated_at is maintained by the database trigger.
    const { data, error } = await c.var.db
      .from('item_topics')
      .update({ status: target })
      .eq('topic_id', topicId)
      .eq('item_id', itemId)
      .eq('status', current.status) // optimistic lock
      .select('item_id, topic_id, status, validated_at')
      .maybeSingle()
    if (error) throw error
    if (!data) throw new HTTPException(409, { message: 'Status changed meanwhile, reload' })
    // Validation queues the drafting in the database (trigger); run it now.
    // Conversations are not drafted: a reply is never published by an API.
    if (target === 'validated' && current.module === 'curation')
      await c.env.JOBS.send({ type: 'draft', topicId, itemId })
    return c.json(data)
  })
