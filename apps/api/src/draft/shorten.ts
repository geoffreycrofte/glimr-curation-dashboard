import { claudeCostUsd, langName, postLength, type Lang, type TopicConfig } from '@glimr/shared'
import { z } from 'zod'
import type { UsageEntry } from '../collect/types'
import type { ComposeModel, StructuredResult } from '../compose/model'

/** Bump when the prompt changes. Stored in usage_log units. */
export const SHORTEN_PROMPT_VERSION = 'shorten-v1'
/** Times a post still too long is sent back; after that it is kept as is (the board flags it). */
export const MAX_SHORTEN_ROUNDS = 2

/** A post over the room its networks leave for the text. */
export interface TooLong {
  /** Any stable name, to match the answer (`bluesky_w/fr`). */
  id: string
  lang: Lang
  text: string
  max: number
}

/**
 * Only how the tool works: fit under a counted limit, keep the facts and the language.
 * Which words to abbreviate or drop in the person's own way is their setting
 * (ai.shortening_rules), with their post rules.
 */
export function shortenSystemPrompt(config: TopicConfig): string {
  const { shortening_rules, post_rules } = config.ai
  const section = (title: string, rules: string) =>
    rules.trim() ? `\n\n# ${title}\n${rules.trim()}` : ''
  return `You shorten social media posts that are over the character limit of the networks they are published on.

# How to shorten
- Each post must end at or under its limit, counting every character (an emoji counts as one). Aim a little under it.
- Shorten in this order, and stop as soon as the post fits:
  1. Apply the shortening rules below, if any.
  2. Use the usual short forms of the post's language: abbreviated months and days, ordinals and numbers in digits, common abbreviations.
  3. Remove adverbs, filler words and repetitions.
  4. Remove the least important detail or sentence.
- Keep the facts, names, numbers and meaning: never add anything, never change a fact.
- Keep the post in its language, its tone, its emoji and its hashtags unless removing a hashtag is needed to fit.
- Return the whole shortened post, without the link (it is added after the text).${section('Shortening rules', shortening_rules)}${section('Post rules', post_rules)}`
}

export function shortenUserMessage(posts: readonly TooLong[]): string {
  return posts
    .map(
      (p) =>
        `## ${p.id}\nLanguage: ${langName(p.lang, 'en')}. Length: ${postLength(p.text)} characters. Limit: ${p.max} characters.\n\n${p.text}`,
    )
    .join('\n\n')
}

export function shortenSchema(posts: readonly TooLong[]) {
  return z.object({
    posts: z.object(
      Object.fromEntries(
        posts.map((p) => [
          p.id,
          z.string().describe(`The post ${p.id}, at most ${p.max} characters`),
        ]),
      ),
    ),
  })
}

/** Cost of a shortening call, for usage_log. */
export function shortenUsage(
  result: StructuredResult<unknown>,
  requested: string,
): UsageEntry | null {
  if (!result.usage) return null
  const model = result.model ?? requested
  return {
    provider: 'anthropic',
    model,
    operation: 'shorten',
    units: { ...result.usage, prompt_version: SHORTEN_PROMPT_VERSION },
    cost_usd: claudeCostUsd(model, result.usage),
  }
}

export interface ShortenDeps {
  model: ComposeModel
  apiKey: string
  modelId: string
  effort: 'low' | 'medium' | 'high'
  config: TopicConfig
  /** Each call, to log its cost (shortenUsage). */
  onUsage?: (result: StructuredResult<unknown>) => Promise<void>
}

/**
 * Sends the posts over their limit back to the model until they fit (MAX_SHORTEN_ROUNDS at
 * most). Returns the new text of each post it shortened, by id; a post the model could not
 * bring under its limit keeps its shortest version.
 */
export async function shortenPosts(
  deps: ShortenDeps,
  posts: readonly TooLong[],
): Promise<Map<string, string>> {
  const shortened = new Map<string, string>()
  let pending = posts.filter((p) => postLength(p.text) > p.max)
  for (let round = 0; round < MAX_SHORTEN_ROUNDS && pending.length; round++) {
    const result = await deps.model<{ posts: Record<string, string> }>({
      apiKey: deps.apiKey,
      model: deps.modelId,
      effort: deps.effort,
      system: shortenSystemPrompt(deps.config),
      content: shortenUserMessage(pending),
      schema: shortenSchema(pending),
    })
    await deps.onUsage?.(result)
    if (!result.ok) break
    const next: TooLong[] = []
    for (const post of pending) {
      const text = result.output.posts[post.id]?.trim()
      // An empty or longer answer is not kept.
      if (!text || postLength(text) >= postLength(post.text)) {
        next.push(post)
        continue
      }
      shortened.set(post.id, text)
      if (postLength(text) > post.max) next.push({ ...post, text })
    }
    pending = next
  }
  return shortened
}
