import {
  claudeCostUsd,
  DRAFT_CHANNELS,
  draftTargets,
  groupBodyLimit,
  longestSignatures,
  missingPosts,
  postGroups,
  postLength,
  POST_LIMITS,
  SOURCE_TEXT_MIN,
  type DraftChannel,
  type DraftTarget,
  type Lang,
  type PostGroup,
  type TopicConfig,
} from '@glimr/shared'
import type { UsageEntry } from '../collect/types'
import type { ComposeModel } from '../compose/model'
import type { DraftModel, DraftResult } from './model'
import { shortenPosts, shortenUsage, type TooLong } from './shorten'
import {
  DRAFT_PROMPT_VERSION,
  draftSystemPrompt,
  draftUserMessage,
  type DraftOutput,
} from './prompt'

export interface PendingDraft {
  item_id: string
  topic_id: string
  workspace_id: string
  topic_name_en: string
  topic_config: TopicConfig
  monthly_budget_usd: number
  draft_attempts: number
  /** 'missing': only the posts the item lacks; summaries and other posts stay. */
  draft_scope: 'all' | 'missing'
  /** Posts the item already has (read for the 'missing' scope). */
  existing_posts: { channel: DraftChannel; lang: Lang | null }[]
  title: string
  canonical_url: string
  published_at: string | null
  source_lang: string | null
  fetched_content: string | null
  /** Note of the person who validated the item (instructions and their view), if any. */
  note?: string | null
}

export interface DraftWrite {
  model: string
  prompt_version: string
  summaries: { lang: Lang; summary: string }[]
  key_excerpt: string
  source_nature: string
  posts: { channel: DraftChannel; lang: Lang; body: string }[]
  /** Only add these posts: summaries and existing posts are left as they are. */
  posts_only?: boolean
}

export interface DraftStore {
  pending(options: { limit: number; topicId?: string; itemId?: string }): Promise<PendingDraft[]>
  anthropicKey(workspaceId: string): Promise<string | undefined>
  /** Why there is no key (quota used up on plans where Glimr provides the AI). */
  missingKeyError?(workspaceId: string): Promise<string>
  markCredentialInvalid(workspaceId: string): Promise<void>
  monthCostUsd(topicId: string): Promise<number>
  /** Page text for items collected without content (manual links, short feeds). */
  fetchContent(item: PendingDraft): Promise<string | null>
  saveDraft(item: PendingDraft, draft: DraftWrite): Promise<void>
  /** final: no retry (insufficient content, budget, missing key). */
  saveFailure(item: PendingDraft, error: string, final: boolean): Promise<void>
  logUsage(item: PendingDraft, usage: UsageEntry): Promise<void>
}

export const MAX_DRAFT_ATTEMPTS = 3
export const MAX_DRAFTS_PER_RUN = 5
/** Below this, the stored content is considered too thin and the page is fetched. */
const MIN_CONTENT_CHARS = SOURCE_TEXT_MIN

const EMPTY_WRITE: DraftWrite = {
  model: '',
  prompt_version: DRAFT_PROMPT_VERSION,
  summaries: [],
  key_excerpt: '',
  source_nature: '',
  posts: [],
}

export interface DraftReport {
  drafted: number
  failed: number
  skipped: number
}

/**
 * `texts`: posts shortened after the call, by `group/lang`; they replace the model's text.
 * A group's text is copied to each of its networks, in the languages it publishes in.
 */
export function toDraftWrite(
  output: DraftOutput,
  model: string,
  groups: readonly PostGroup[],
  langs: readonly Lang[],
  texts: ReadonlyMap<string, string> = new Map(),
): DraftWrite {
  // A language the model left out is skipped rather than saved empty.
  return {
    model,
    prompt_version: DRAFT_PROMPT_VERSION,
    summaries: langs.flatMap((lang) => {
      const summary = output.summaries[lang]?.trim()
      return summary ? [{ lang, summary }] : []
    }),
    key_excerpt: output.key_excerpt.trim(),
    source_nature: output.source_type,
    posts: groups.flatMap((group) =>
      group.targets.flatMap(({ channel, langs: postLangs }) =>
        postLangs.flatMap((lang) => {
          const body = (
            texts.get(`${group.key}/${lang}`) ?? output.posts[group.key]?.[lang]
          )?.trim()
          return body ? [{ channel, lang, body }] : []
        }),
      ),
    ),
  }
}

/**
 * A post the model wrote in a loop (the same words or hashtags over and over until its
 * output ran out): far over the network's limit, or more hashtags than any network takes.
 * A guard against a broken output, not a style rule: the person's own rules decide the
 * length and the hashtags of a normal post.
 */
const RUNAWAY_LENGTH_FACTOR = 1.5
const RUNAWAY_HASHTAGS = 30
export function isRunawayPost(channel: DraftChannel, body: string): boolean {
  if (postLength(body) > POST_LIMITS[channel] * RUNAWAY_LENGTH_FACTOR) return true
  return (body.match(/(^|\s)#[\p{L}\p{N}_]+/gu) ?? []).length > RUNAWAY_HASHTAGS
}

function usageEntry(result: DraftResult, requestedModel: string): UsageEntry | null {
  if (!result.usage) return null
  const model = result.model ?? requestedModel
  return {
    provider: 'anthropic',
    model,
    operation: 'draft',
    units: { ...result.usage, prompt_version: DRAFT_PROMPT_VERSION },
    cost_usd: claudeCostUsd(model, result.usage),
  }
}

/**
 * Writes summaries and post drafts for the items queued for drafting. Each topic has a
 * monthly budget: once spent, drafting stops (triage goes on, as in docs/CONTEXT.md).
 */
export async function draft(deps: {
  store: DraftStore
  model: DraftModel
  /** Shortens the posts over their networks' limit; without it, posts are kept as written. */
  shorten?: ComposeModel
  topicId?: string
  itemId?: string
  limit?: number
}): Promise<DraftReport> {
  const report: DraftReport = { drafted: 0, failed: 0, skipped: 0 }
  const pending = await deps.store.pending({
    limit: deps.limit ?? MAX_DRAFTS_PER_RUN,
    topicId: deps.topicId,
    itemId: deps.itemId,
  })
  const blocked = new Set<string>()

  for (const item of pending) {
    if (blocked.has(item.workspace_id)) {
      report.skipped++
      continue
    }
    if ((await deps.store.monthCostUsd(item.topic_id)) >= item.monthly_budget_usd) {
      await deps.store.saveFailure(item, 'budget_exceeded', true)
      report.skipped++
      continue
    }
    const apiKey = await deps.store.anthropicKey(item.workspace_id)
    if (!apiKey) {
      const reason =
        (await deps.store.missingKeyError?.(item.workspace_id)) ?? 'missing_credential:anthropic'
      await deps.store.saveFailure(item, reason, true)
      report.skipped++
      continue
    }

    let content = item.fetched_content ?? ''
    if (content.length < MIN_CONTENT_CHARS)
      content = (await deps.store.fetchContent(item)) ?? content

    // Missing posts only: nothing to write when the item already has them all.
    const missing =
      item.draft_scope === 'missing' ? missingPosts(item.topic_config, item.existing_posts) : null
    if (missing && !missing.length) {
      await deps.store.saveDraft(item, { ...EMPTY_WRITE, posts_only: true })
      report.drafted++
      continue
    }

    const requestedModel = item.topic_config.ai.draft_model
    // Each channel in the languages its accounts publish in; missing posts: only those.
    const targets: DraftTarget[] = missing
      ? DRAFT_CHANNELS.flatMap((channel) => {
          const langs = item.topic_config.output_langs.filter((lang) =>
            missing.some((m) => m.channel === channel && m.lang === lang),
          )
          return langs.length ? [{ channel, langs }] : []
        })
      : draftTargets(item.topic_config)
    // Summaries: in every language of the topic (missing posts: only their languages).
    const langs = missing
      ? item.topic_config.output_langs.filter((lang) => missing.some((m) => m.lang === lang))
      : item.topic_config.output_langs
    const signatures = longestSignatures(item.topic_config)
    const call = (callGroups: PostGroup[], callLangs: readonly Lang[]) =>
      deps.model({
        langs: callLangs,
        groups: callGroups,
        apiKey,
        model: requestedModel,
        effort: item.topic_config.ai.draft_effort,
        system: draftSystemPrompt({ name_en: item.topic_name_en, config: item.topic_config }),
        user: draftUserMessage(
          {
            ...item,
            content,
            // Notes are read only while the topic has them on.
            note: item.topic_config.ai.item_notes ? item.note : null,
          },
          callGroups,
          signatures,
        ),
      })
    // Posts over what their networks take go back to the model to be shortened.
    const fit = async (output: DraftOutput, callGroups: PostGroup[]) => {
      if (!deps.shorten) return new Map<string, string>()
      const tooLong: TooLong[] = callGroups.flatMap((group) => {
        const max = groupBodyLimit(group.channels, item.canonical_url, signatures)
        return group.langs.flatMap((lang) => {
          const text = output.posts[group.key]?.[lang]?.trim()
          // A post written in a loop is written again instead (below).
          if (!text || postLength(text) <= max) return []
          if (group.channels.some((channel) => isRunawayPost(channel, text))) return []
          return [{ id: `${group.key}/${lang}`, lang, text, max }]
        })
      })
      if (!tooLong.length) return new Map<string, string>()
      return shortenPosts(
        {
          model: deps.shorten,
          apiKey,
          modelId: requestedModel,
          effort: 'low',
          config: item.topic_config,
          onUsage: async (shortened) => {
            const entry = shortenUsage(shortened, requestedModel)
            if (entry) await deps.store.logUsage(item, entry)
          },
        },
        tooLong,
      )
    }
    const groups = postGroups(item.topic_config, targets)
    const result = await call(groups, langs)
    const usage = usageEntry(result, requestedModel)
    if (usage) await deps.store.logUsage(item, usage)

    if (result.ok) {
      if (result.output.insufficient_content) {
        await deps.store.saveFailure(item, 'insufficient_content', true)
        report.failed++
        continue
      }
      const write = toDraftWrite(
        result.output,
        result.model,
        groups,
        langs,
        await fit(result.output, groups),
      )
      // A post written in a loop is not saved: it is written again, alone, once.
      const runaway = write.posts.filter((p) => isRunawayPost(p.channel, p.body))
      const kept = write.posts.filter((p) => !runaway.includes(p))
      await deps.store.saveDraft(
        item,
        missing ? { ...write, posts_only: true, posts: kept } : { ...write, posts: kept },
      )
      if (runaway.length) {
        const retryTargets = DRAFT_CHANNELS.flatMap((channel) => {
          const postLangs = runaway.filter((p) => p.channel === channel).map((p) => p.lang)
          return postLangs.length ? [{ channel, langs: postLangs }] : []
        })
        const retryLangs = [...new Set(runaway.map((p) => p.lang))]
        const retryGroups = postGroups(item.topic_config, retryTargets)
        const retry = await call(retryGroups, retryLangs)
        const retryUsage = usageEntry(retry, requestedModel)
        if (retryUsage) await deps.store.logUsage(item, retryUsage)
        if (retry.ok && !retry.output.insufficient_content) {
          const posts = toDraftWrite(
            retry.output,
            retry.model,
            retryGroups,
            retryLangs,
            await fit(retry.output, retryGroups),
          ).posts
          const good = posts.filter((p) => !isRunawayPost(p.channel, p.body))
          if (good.length)
            await deps.store.saveDraft(item, { ...EMPTY_WRITE, posts_only: true, posts: good })
        }
      }
      report.drafted++
      continue
    }
    if (result.error === 'invalid_credential') {
      await deps.store.markCredentialInvalid(item.workspace_id)
      await deps.store.saveFailure(item, 'invalid_credential:anthropic', true)
      blocked.add(item.workspace_id)
      report.failed++
      continue
    }
    if (result.error === 'rate_limited') {
      blocked.add(item.workspace_id)
      report.skipped++
      continue
    }
    await deps.store.saveFailure(item, result.error, item.draft_attempts + 1 >= MAX_DRAFT_ATTEMPTS)
    report.failed++
  }
  return report
}
