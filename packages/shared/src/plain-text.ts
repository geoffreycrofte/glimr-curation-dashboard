/**
 * Reading text from a page excerpt: collected pages often come as Markdown, whose marks
 * (headings, links with their address) are noise to a reader and push long addresses into
 * the text. Keeps the words: a link becomes its label, an image goes, heading and emphasis
 * marks go. Paragraphs (blank lines) stay.
 */
export function markdownToPlain(text: string): string {
  return (
    text
      // Images, then links: their label only.
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      // Heading, quote and list marks at the start of a line.
      .replace(/^[ \t]{0,3}(?:#{1,6}[ \t]+|>[ \t]?)/gm, '')
      // Bold and italic marks around words.
      .replace(/(\*\*|__)(?=\S)([^\n]*?\S)\1/g, '$2')
  )
}
