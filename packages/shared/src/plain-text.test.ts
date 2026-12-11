import { describe, expect, it } from 'vitest'
import { markdownToPlain } from './plain-text'

describe('markdownToPlain', () => {
  it('keeps the label of a link and drops its address', () => {
    expect(markdownToPlain('meldde [Czech Tech](https://example.org/a-very-long-path).')).toBe(
      'meldde Czech Tech.',
    )
  })

  it('drops images and heading marks, keeps paragraphs', () => {
    expect(markdownToPlain('# Titel\n\n![logo](https://e.org/l.png)Tekst\n\n## Deel')).toBe(
      'Titel\n\nTekst\n\nDeel',
    )
  })

  it('drops bold marks but leaves a lone star or a hash inside a line', () => {
    expect(markdownToPlain('**Opvallend**: 5 * 3, issue #12')).toBe('Opvallend: 5 * 3, issue #12')
  })
})
