import { describe, expect, it } from 'vitest'
import {
  createKeywordIndex,
  editDistance,
  normalizeSearchText,
  parseKeywordQuery,
  termQuality,
  type SearchDoc,
} from './search'

const doc = (id: string, title: string, summary = '', url = ''): SearchDoc => ({
  id,
  fields: [
    { text: title, weight: 3 },
    { text: url, weight: 1.5 },
    { text: summary, weight: 1 },
  ],
})

describe('normalizeSearchText', () => {
  it('drops accents, case and punctuation', () => {
    expect(normalizeSearchText('Écran : Capture-d’écran, RGAA 4.1 !')).toBe(
      'ecran capture d ecran rgaa 4 1',
    )
  })
})

describe('parseKeywordQuery', () => {
  it('splits words and keeps quoted phrases together', () => {
    expect(parseKeywordQuery('outil "lecteur d’écran" a GitHub')).toEqual({
      terms: ['outil', 'github'],
      phrases: ['lecteur d ecran'],
    })
  })

  it('treats one quoted word as a word', () => {
    expect(parseKeywordQuery('"axe" axe')).toEqual({ terms: ['axe'], phrases: [] })
  })
})

describe('editDistance', () => {
  it('counts a transposition as one edit', () => {
    expect(editDistance('capture', 'captrue', 2)).toBe(1)
    expect(editDistance('screen', 'scren', 1)).toBe(1)
  })

  it('stops past the maximum', () => {
    expect(editDistance('contrast', 'bluesky', 2)).toBe(3)
  })
})

describe('termQuality', () => {
  it('ranks exact, prefix, inside, typo', () => {
    const exact = termQuality('screen', 'screen')
    const prefix = termQuality('scree', 'screenshot')
    const inside = termQuality('shot', 'screenshot')
    const typo = termQuality('scren', 'screen')
    expect(exact).toBeGreaterThan(prefix)
    expect(prefix).toBeGreaterThan(inside)
    expect(inside).toBeGreaterThan(typo)
    expect(typo).toBeGreaterThan(0)
  })

  it('allows no typo in short words', () => {
    expect(termQuality('axe', 'ace')).toBe(0)
  })
})

describe('createKeywordIndex', () => {
  const index = createKeywordIndex([
    doc(
      'a',
      'Un outil de captures d’écran',
      'Extension GitHub pour documenter',
      'https://github.com/x/shot',
    ),
    doc('b', 'Les captures de la semaine', 'Veille'),
    doc('c', 'Contrast checker', 'Vérifier le contraste des couleurs'),
    doc('d', 'Outil GitHub', 'Automatiser les tests'),
  ])

  it('ranks the items holding every word first (AND), then the others (OR)', () => {
    const hits = index.search('outil capture github')
    expect(hits.map((h) => h.id)).toEqual(['a', 'd', 'b'])
    expect(hits[0]).toMatchObject({ level: 'all' })
    expect(hits[1]).toMatchObject({ level: 'some' })
  })

  it('finds a word with a typo', () => {
    const hits = index.search('contrsate')
    expect(hits.map((h) => h.id)).toEqual(['c'])
    expect(hits[0]!.level).toBe('fuzzy')
  })

  it('finds words without their accents', () => {
    expect(index.search('ecran').map((h) => h.id)).toEqual(['a'])
  })

  it('requires a quoted phrase as written', () => {
    expect(index.search('"captures de la"').map((h) => h.id)).toEqual(['b'])
  })

  it('returns nothing for an empty query', () => {
    expect(index.search('  "" a ')).toEqual([])
  })
})
