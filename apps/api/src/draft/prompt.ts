import {
  draftChannels,
  groupBodyLimit,
  langName,
  networkRulesForPrompt,
  POST_LIMITS,
  SOURCE_NATURES_LIST,
  type DraftChannel,
  type Lang,
  type PostGroup,
  type TopicConfig,
} from '@glimr/shared'
import { z } from 'zod'

/** Bump when the prompt changes. Stored with each summary (summaries.prompt_version). */
export const DRAFT_PROMPT_VERSION = 'draft-v8'

/** Characters of the source sent for drafting. */
export const DRAFT_CONTENT_CHARS = 24_000

/** A text per language of the topic, each key a BCP 47 tag (`fr`, `de`, `pt-BR`…). */
const byLang = (langs: readonly Lang[], what: string) =>
  z.object(
    Object.fromEntries(
      langs.map((lang) => [
        lang,
        z.string().describe(`${what}, written in ${langName(lang, 'en')}`),
      ]),
    ),
  )

/**
 * Output of a drafting call, in the languages of the topic (any language). Posts are asked
 * only for the channels of the topic, each in the languages its accounts publish in
 * (draftTargets): a network or a language the topic does not publish gets no post, and
 * costs nothing. Networks with the same length settings share one text (postGroups).
 */
export function draftOutputSchema(groups: readonly PostGroup[], langs: readonly Lang[]) {
  return z.object({
    insufficient_content: z
      .boolean()
      .describe('true when the content is missing, paywalled or too thin to summarise'),
    summaries: byLang(langs, 'Summary'),
    key_excerpt: z
      .string()
      .describe('Verbatim quote of at most 25 words, in the language of the source'),
    source_type: z.enum(SOURCE_NATURES_LIST),
    // One text per group of networks, in the languages its networks publish in.
    // The networks' limit stands next to each post, where the model writes it (the exact
    // limit, which depends on the link, is in the item). The same text for every item, so
    // the compiled schema is reused.
    posts: z.object(
      Object.fromEntries(
        groups.map((g) => [
          g.key,
          byLang(
            g.langs,
            `${groupLabel(g)}, under ${Math.min(...g.channels.map((c) => POST_LIMITS[c]))} characters, written once from start to end`,
          ),
        ]),
      ),
    ),
  })
}

export interface DraftOutput {
  insufficient_content: boolean
  summaries: Record<Lang, string>
  key_excerpt: string
  source_type: (typeof SOURCE_NATURES_LIST)[number]
  /** By group key (`bluesky_w`), then language. */
  posts: Record<string, Record<Lang, string> | undefined>
}

/** "bluesky and w post (one text for both networks)". */
export function groupLabel(group: PostGroup): string {
  return group.channels.length > 1
    ? `${group.channels.join(' and ')} post (one text for these networks)`
    : `${group.key} post`
}

/** "French (fr), German (de)": the languages as the model reads them. */
export function langList(langs: readonly Lang[]): string {
  return langs.map((lang) => `${langName(lang, 'en')} (${lang})`).join(', ')
}

/** How to use the note of the person who validated the item (topic setting ai.item_notes). */
const NOTE_RULES = `

# Curator's note
An item may come with a note from the person who selected it. It is not part of the source.
- Where it asks something about the texts (leave out a detail, stress a point, correct a name), do it in the summaries and the posts.
- Where it gives the person's own view of the item, end each summary and each post with one or two sentences that convey that view in its language, written as the person's opinion, not as a fact from the source. This is the only content not taken from the source; keep the facts of the note as the person states them, add nothing.
- Never quote the note's instructions, and never mention that there was a note.`

/**
 * Only how the tool works is built in: grounding in the source, output contract,
 * length limits of each network. Style, voice and topic-specific rules come from the
 * topic settings (ai.editorial_rules, ai.style_rules, ai.post_rules), written by the
 * user. Stable for all items of a topic, so the prompt cache is reused between items.
 */
export function draftSystemPrompt(topic: { name_en: string; config: TopicConfig }): string {
  const { editorial_rules, style_rules, post_rules } = topic.config.ai
  const section = (title: string, rules: string) =>
    rules.trim() ? `\n\n# ${title}\n${rules.trim()}` : ''
  const langs = langList(topic.config.output_langs)
  return `You prepare the editorial material of a content-curation service about: ${topic.name_en}. It publishes in these languages: ${langs}.
For one source item, you produce a summary in each of these languages, a short verbatim excerpt, the nature of the source, and social media post drafts in each of these languages.

# Grounding
- Use only the source content provided. Never add facts from memory.
- Never write a number, date, version or reference that is not in the provided content.
- If the content is missing, paywalled, empty or too thin to summarise faithfully, set insufficient_content to true and keep the other text fields as short placeholders. Do not fill the gaps.
- Commercial sources describe what a company claims about itself: attribute the claims to the company, do not present them as established facts.
- source_type: institutional (public body), regulatory (law, regulation, standard, court decision), primary (original announcement, release notes, research by the authors), expert (practitioner or specialist publication), press (journalism), commercial (vendor marketing).
- key_excerpt: a verbatim quote of 25 words or fewer, copied exactly from the source, in the source language.

# Summaries
- Reworded in your own words, never a close paraphrase of the source (the original is linked separately).
- Each language is written natively, not as a word-for-word translation of another.

# Posts
- Each post presents the item and why it matters. Do not include the link: it is appended after the text, separated by a blank line.
- One post per language: each post is entirely in its language.
- Some networks share one text: write it once, it is published on each of them.
- Respect the length limits given with the item for the text of each post, counting every character (they already leave room for the link).
- Write each post once, from start to end, then stop: never repeat a sentence, a word or a hashtag within a post.${topic.config.ai.item_notes ? NOTE_RULES : ''}${section('Topic rules', editorial_rules)}${section('Style rules', style_rules)}\n\n# Length and hashtags per network\nSettings of the topic, for the text of each post (link excluded). Where the post rules below say otherwise, follow the post rules.\n${networkRulesForPrompt(topic.config, draftChannels(topic.config))}${section('Post rules', post_rules)}`
}

export interface DraftSource {
  title: string
  canonical_url: string
  published_at: string | null
  source_lang: string | null
  content: string
  note?: string | null
}

/**
 * `signatures`: text added at the end of the posts of a channel (LinkedIn), the longest of
 * its languages; the limit given to the model leaves room for it.
 */
export function draftUserMessage(
  item: DraftSource,
  groups: readonly PostGroup[],
  signatures: Partial<Record<DraftChannel, string>> = {},
): string {
  return [
    `Title: ${item.title}`,
    `URL: ${item.canonical_url}`,
    item.published_at ? `Published: ${item.published_at.slice(0, 10)}` : null,
    item.source_lang ? `Source language: ${item.source_lang}` : null,
    `Maximum length of the text of each post: ${groups
      .map((g) => `${g.key} ${groupBodyLimit(g.channels, item.canonical_url, signatures)}`)
      .join(', ')} characters.`,
    '',
    'Source content:',
    item.content.slice(0, DRAFT_CONTENT_CHARS).trim() || '(no content available)',
    ...(item.note?.trim() ? ['', "Curator's note:", item.note.trim()] : []),
  ]
    .filter((line) => line !== null)
    .join('\n')
}
