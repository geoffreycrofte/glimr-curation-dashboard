/**
 * Technical vocabulary shared by the API, the jobs and the board.
 * The gold-panning metaphor (nugget, pan…) lives only in UI translations.
 */

/** Key of a content kind, from the kinds of the topic (topic config `kinds`). */
export type ItemKind = string

export const ITEM_TOPIC_STATUSES = [
  'new',
  'validated',
  'rejected',
  'published',
  'archived',
] as const
export type ItemTopicStatus = (typeof ITEM_TOPIC_STATUSES)[number]

/**
 * Statuses that collection jobs must never reset to `new` (anti-reproposition).
 * The user can still move a rejected item manually; tools re-open on change_signature.
 */
export const LOCKED_STATUSES: readonly ItemTopicStatus[] = ['published', 'rejected']

export const ITEM_ORIGINS = ['collected', 'manual'] as const
export type ItemOrigin = (typeof ITEM_ORIGINS)[number]

/**
 * rss, exa, github feed the curation board; hackernews and bluesky bring
 * conversations to the engagement tool (see moduleOfSourceType).
 */
export const SOURCE_TYPES = ['rss', 'exa', 'github', 'hackernews', 'bluesky'] as const
export type SourceType = (typeof SOURCE_TYPES)[number]

/** Facts of a conversation (engagement), shared with the item: where and who. */
export interface ConversationMeta {
  platform?: 'hackernews' | 'bluesky'
  author?: string
  /** Thread the conversation belongs to (a comment's story, a reply's root post). */
  thread_title?: string
  points?: number
  comments?: number
}

/** Community of a conversation, for the weekly limit of replies: its platform for now. */
export function communityOf(meta: ConversationMeta): string {
  return meta.platform ?? 'other'
}

/** What the engagement triage proposes for a conversation. */
export const ENGAGEMENT_DECISIONS = ['reply', 'watch', 'skip'] as const
export type EngagementDecision = (typeof ENGAGEMENT_DECISIONS)[number]
export const ENGAGEMENT_RISKS = ['low', 'medium', 'high'] as const
export type EngagementRisk = (typeof ENGAGEMENT_RISKS)[number]

export const CHANNELS = ['linkedin', 'bluesky', 'mastodon', 'w'] as const
export type Channel = (typeof CHANNELS)[number]

export const POST_STATUSES = ['draft', 'scheduled', 'sent', 'failed'] as const
export type PostStatus = (typeof POST_STATUSES)[number]

export const SOURCE_NATURES = [
  'institutional',
  'regulatory',
  'primary',
  'expert',
  'press',
  'commercial',
] as const
export type SourceNature = (typeof SOURCE_NATURES)[number]

export const DRAFT_MODES = ['on_validate', 'on_display'] as const
export type DraftMode = (typeof DRAFT_MODES)[number]

export interface Topic {
  id: string
  workspace_id: string
  slug: string
  name_fr: string
  name_en: string
  active: boolean
  monthly_budget_usd: number
}

export interface BoardItem {
  item_id: string
  topic_id: string
  canonical_url: string
  title: string
  source_lang: string | null
  kind: ItemKind | null
  origin: ItemOrigin
  published_at: string | null
  discovered_at: string
  relevance_score: number | null
  is_commercial: boolean | null
  triage_reason: string | null
  draft_status: 'none' | 'pending' | 'ready' | 'failed'
  draft_error: string | null
  status: ItemTopicStatus
  validated_at: string | null
  /** Slot of the item in the diffusion queue. */
  publish_at: string | null
  /** Note of the person who validated it (topic setting ai.item_notes; lists and pages). */
  note?: string | null
  /** A recent item of the topic that reports the same story, found at triage (lists only). */
  same_story?: { item_id: string; title: string } | null
}

/** A conversation of the engagement tool, as listed on its board. */
export interface Conversation {
  item_id: string
  topic_id: string
  status: ItemTopicStatus
  canonical_url: string
  title: string
  /** Start of the post or comment, to judge without opening it. */
  excerpt: string | null
  source_lang: string | null
  published_at: string | null
  discovered_at: string
  meta: ConversationMeta
  /** Opportunity, 0 to 100 (null: waiting for the engagement triage). */
  relevance_score: number | null
  triage_reason: string | null
  engagement_decision: EngagementDecision | null
  engagement_angle: string | null
  engagement_risk: EngagementRisk | null
  /** Reply drafted by the AI on request; the person posts it themself. */
  reply_draft: string | null
  reply_status: 'none' | 'pending' | 'ready' | 'failed'
  reply_error: string | null
  /** When the person marked it as replied. */
  replied_at: string | null
}

export interface Source {
  id: string
  topic_id: string
  /** Tool the source feeds; set from its type when it is created. */
  module: 'curation' | 'engagement'
  type: SourceType
  label: string
  config: Record<string, unknown>
  active: boolean
  default_kind: ItemKind | null
  interval_hours: number | null
  last_run_at: string | null
  last_error: string | null
  run_requested_at: string | null
  last_run_stats: SourceRunStats | null
  created_at: string
}

export interface SourceRunStats {
  collected: number
  new_items: number
  linked: number
  duplicates: number
  reopened: number
  known: number
}
