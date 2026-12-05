/**
 * Keyword search over the items of a topic, run in the board on a small index (title,
 * address, summaries). Each word of the query counts on its own (OR); an item that holds
 * every word ranks first (AND); a word with a typo still finds its match (fuzzy).
 * "Words in quotes" must appear together, as written.
 */
import type { ItemTopicStatus } from './domain'

/** Where a search looks: what went out (default), what was kept, or every item. */
export const SEARCH_SCOPES = ['published', 'kept', 'all'] as const
export type SearchScope = (typeof SEARCH_SCOPES)[number]
export const SEARCH_SCOPE_STATUSES: Record<SearchScope, readonly ItemTopicStatus[]> = {
  published: ['published'],
  kept: ['validated', 'published'],
  all: ['new', 'validated', 'published', 'rejected', 'archived'],
}

/** Items a search looks at, at most (the most recent first). */
export const SEARCH_MAX_ITEMS = 2000
/** Items the AI search reads, at most: the most recent ones of the scope. */
export const AI_SEARCH_MAX_ITEMS = 400
export const AI_SEARCH_MAX_RESULTS = 10
export const AI_SEARCH_QUERY_MAX = 500

export interface SearchField {
  text: string
  /** How much a match in this field counts (title above summary, for instance). */
  weight: number
}

export interface SearchDoc {
  id: string
  fields: SearchField[]
}

/** all: every word and phrase found as written; some: at least one; fuzzy: only with typos. */
export type MatchLevel = 'all' | 'some' | 'fuzzy'

export interface SearchHit {
  id: string
  score: number
  level: MatchLevel
}

export interface KeywordQuery {
  terms: string[]
  phrases: string[]
}

/** Lower case, without accents, every run of other characters as one space. */
export function normalizeSearchText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

const words = (text: string): string[] => {
  const normalized = normalizeSearchText(text)
  return normalized ? normalized.split(' ') : []
}

/** Words of one character find too much to mean anything: left out. */
const MIN_TERM_LENGTH = 2

export function parseKeywordQuery(query: string): KeywordQuery {
  const phrases: string[] = []
  const rest = query.replace(/"([^"]*)"/g, (_match, phrase: string) => {
    const normalized = normalizeSearchText(phrase)
    if (normalized.includes(' ')) phrases.push(normalized)
    // One quoted word is just a word.
    else if (normalized) return ` ${normalized} `
    return ' '
  })
  const terms = [...new Set(words(rest).filter((w) => w.length >= MIN_TERM_LENGTH))]
  return { terms, phrases: [...new Set(phrases)] }
}

/** Typos allowed for a word of this length: none under 4 letters, then 1, then 2. */
export function allowedTypos(length: number): number {
  if (length < 4) return 0
  if (length < 7) return 1
  return 2
}

/**
 * Edit distance with transpositions (optimal string alignment), or max + 1 as soon as it
 * goes over max: the search only needs to know whether a word is close enough.
 */
export function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prevPrev: number[] = []
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let value = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        value = Math.min(value, prevPrev[j - 2]! + 1)
      row.push(value)
      if (value < rowMin) rowMin = value
    }
    if (rowMin > max) return max + 1
    prevPrev = prev
    prev = row
  }
  return prev[b.length]!
}

/** How well one word of an item answers one word of the query (0: not at all). */
const EXACT = 1
const PREFIX = 0.8
const INSIDE = 0.6
const TYPO = 0.5
/** Prefix and "inside" count as found as written; a typo does not. */
const AS_WRITTEN = INSIDE

export function termQuality(term: string, word: string): number {
  if (word === term) return EXACT
  if (term.length >= 3 && word.startsWith(term)) return PREFIX
  if (term.length >= 4 && word.includes(term)) return INSIDE
  const max = allowedTypos(term.length)
  if (!max) return 0
  // A word being typed: its typo is in what is already written.
  const distance = Math.min(
    editDistance(term, word, max),
    word.length > term.length ? editDistance(term, word.slice(0, term.length), max) + 0.5 : max + 1,
  )
  return distance <= max ? TYPO - 0.15 * (Math.ceil(distance) - 1) : 0
}

interface Posting {
  doc: number
  weight: number
}

export interface KeywordIndex {
  search: (query: string, limit?: number) => SearchHit[]
}

/** Builds the index once; each search then only looks at the words of the corpus. */
export function createKeywordIndex(docs: readonly SearchDoc[]): KeywordIndex {
  const postings = new Map<string, Posting[]>()
  const texts = docs.map((doc) =>
    doc.fields.map((field) => ({
      text: ` ${normalizeSearchText(field.text)} `,
      weight: field.weight,
    })),
  )
  docs.forEach((doc, index) => {
    const best = new Map<string, number>()
    for (const field of doc.fields)
      for (const word of words(field.text))
        best.set(word, Math.max(best.get(word) ?? 0, field.weight))
    for (const [word, weight] of best) {
      const list = postings.get(word)
      if (list) list.push({ doc: index, weight })
      else postings.set(word, [{ doc: index, weight }])
    }
  })

  function search(query: string, limit = 50): SearchHit[] {
    const { terms, phrases } = parseKeywordQuery(query)
    if (!terms.length && !phrases.length) return []
    // Per document: the best match of each term, and whether it was found as written.
    const scores = new Map<number, { score: number; written: number }>()
    const add = (doc: number, value: number, written: boolean) => {
      const entry = scores.get(doc) ?? { score: 0, written: 0 }
      entry.score += value
      if (written) entry.written += 1
      scores.set(doc, entry)
    }

    for (const term of terms) {
      const best = new Map<number, number>()
      // A word found as written anywhere in the item, even where a typo scores higher.
      const written = new Set<number>()
      for (const [word, list] of postings) {
        const quality = termQuality(term, word)
        if (!quality) continue
        for (const { doc, weight } of list) {
          if (quality * weight > (best.get(doc) ?? 0)) best.set(doc, quality * weight)
          if (quality >= AS_WRITTEN) written.add(doc)
        }
      }
      for (const [doc, value] of best) add(doc, value, written.has(doc))
    }
    for (const phrase of phrases) {
      texts.forEach((fields, doc) => {
        const weights = fields.filter((f) => f.text.includes(` ${phrase} `)).map((f) => f.weight)
        if (weights.length) add(doc, 1.5 * Math.max(...weights), true)
      })
    }

    const wanted = terms.length + phrases.length
    // Every word first (AND), then the most words found as written (OR), then typos.
    return [...scores]
      .sort(([, a], [, b]) => b.written - a.written || b.score - a.score)
      .slice(0, limit)
      .map(([doc, entry]): SearchHit => ({
        id: docs[doc]!.id,
        score: entry.score,
        level: entry.written === wanted ? 'all' : entry.written > 0 ? 'some' : 'fuzzy',
      }))
  }

  return { search }
}
