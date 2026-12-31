// Checks the contrast of the token pairs used by the board, in both themes.
// Usage: node scripts/check-contrast.mjs  (exits 1 on failure)
import { readFileSync } from 'node:fs'

const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8')

/** Colors of one theme: `--name: light-dark(#light, #dark)` or `--name: #same`. */
function tokens(theme) {
  return Object.fromEntries(
    [
      ...css.matchAll(
        /--([\w-]+):\s*(?:light-dark\(\s*(#[0-9a-f]{6})\s*,\s*(#[0-9a-f]{6})\s*\)|(#[0-9a-f]{6}))/gi,
      ),
    ].map((m) => [m[1], m[4] ?? (theme === 'light' ? m[2] : m[3])]),
  )
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

// [foreground, background, minimum]
const PAIRS = [
  ['color-text', 'color-bg', 4.5],
  ['color-text', 'color-surface', 4.5],
  ['color-text', 'color-surface-2', 4.5],
  ['color-text', 'color-accent-soft', 4.5],
  // "Same story" notice of an item card: text and link on the blue tint, its edge and icon.
  ['color-text', 'color-info-soft', 4.5],
  ['color-info', 'color-info-soft', 4.5],
  ['color-info', 'color-surface', 3],
  ['color-text-muted', 'color-bg', 4.5],
  ['color-text-muted', 'color-track', 4.5],
  ['color-text', 'color-track', 4.5],
  ['color-border', 'color-track', 3],
  ['color-text-muted', 'color-surface', 4.5],
  ['color-text-muted', 'color-surface-2', 4.5],
  ['color-accent-text', 'color-bg', 4.5],
  ['color-accent-text', 'color-surface', 4.5],
  ['color-accent-text', 'color-surface-2', 4.5],
  ['color-on-accent', 'color-accent-fill', 4.5],
  ['color-text-muted', 'color-accent-soft', 4.5],
  ['color-text', 'color-neutral-soft', 4.5],
  ['color-text', 'color-success-soft', 4.5],
  ['color-text', 'color-danger-soft', 4.5],
  // Danger notice (.notice[data-tone='danger']): its edge and icon, and a link in it.
  ['color-danger', 'color-danger-soft', 3],
  ['color-accent-text', 'color-danger-soft', 4.5],
  ['color-surface', 'color-text', 4.5],
  ['color-danger', 'color-surface-2', 4.5],
  ['color-on-ink', 'color-ink', 4.5],
  ['color-on-ink-muted', 'color-ink', 4.5],
  ['color-accent-on-ink', 'color-ink', 4.5],
  ['color-success', 'color-surface', 4.5],
  ['color-danger', 'color-surface', 4.5],
  ['color-success', 'color-bg', 4.5],
  // Streak flame (decorative, the text says it): visible on the card around it.
  ['color-flame', 'color-surface', 3],
  // Network logos (decorative, the name is beside them): brand colours, set by each network.
  // Telegram's blue is the lightest (2.6:1 on white): still a recognisable shape.
  ['color-brand-linkedin', 'color-surface', 2.5],
  ['color-brand-linkedin', 'color-surface-2', 2.5],
  ['color-brand-facebook', 'color-surface', 2.5],
  ['color-brand-facebook', 'color-surface-2', 2.5],
  ['color-brand-bluesky', 'color-surface', 2.5],
  ['color-brand-bluesky', 'color-surface-2', 2.5],
  ['color-brand-mastodon', 'color-surface', 2.5],
  ['color-brand-mastodon', 'color-surface-2', 2.5],
  ['color-brand-discord', 'color-surface', 2.5],
  ['color-brand-discord', 'color-surface-2', 2.5],
  ['color-brand-telegram', 'color-surface', 2.5],
  ['color-brand-telegram', 'color-surface-2', 2.5],
  // W's logo: its dark part carries the shape; the two greens light it up.
  ['color-brand-w-ink', 'color-surface', 3],
  ['color-brand-w-ink', 'color-surface-2', 3],
  ['color-brand-w-shade', 'color-surface', 2.5],
  // Its bright green lights the shape up; on white it is faint, as in W's own light logo.
  ['color-brand-w', 'color-surface', 1.3],
  // Status discs (overview): the disc against the card (3:1), its icon against the disc.
  ['color-success-fill', 'color-surface', 3],
  ['color-on-success', 'color-success-fill', 4.5],
  ['color-warning', 'color-surface', 3],
  ['color-warning', 'color-bg', 3],
  ['color-on-warning', 'color-warning', 4.5],
  ['color-neutral-fill', 'color-surface', 3],
  ['color-on-neutral', 'color-neutral-fill', 4.5],
  ['color-danger', 'color-bg', 4.5],
  ['color-border', 'color-bg', 3],
  ['color-border', 'color-surface', 3],
  ['color-focus', 'color-bg', 3],
  ['color-focus', 'color-surface', 3],
  ['color-focus-on-ink', 'color-ink', 3],
  ['color-accent-fill', 'color-ink', 3],
  ['color-ai-violet', 'color-bg', 3],
  ['color-ai-violet', 'color-surface', 3],
  ['color-ai-teal', 'color-bg', 3],
  ['color-ai-teal', 'color-surface', 3],
  // Content types: accents (icons, edges) and soft backgrounds.
  ...['publication', 'conversation', 'creation'].flatMap((kind) => [
    [`color-kind-${kind}`, 'color-surface', 3],
    [`color-kind-${kind}`, 'color-bg', 3],
    [`color-kind-${kind}`, `color-kind-${kind}-soft`, 3],
    ['color-text', `color-kind-${kind}-soft`, 4.5],
    ['color-text-muted', `color-kind-${kind}-soft`, 4.5],
  ]),
  // Toasts.
  ['color-on-success', 'color-success-fill', 4.5],
  // Marketing page.
  ['color-text', 'color-paper', 4.5],
  ['color-text-muted', 'color-paper', 4.5],
  ['color-accent-text', 'color-paper', 4.5],
  ['color-focus', 'color-paper', 3],
  ['color-border', 'color-paper', 3],
  ['color-on-olive', 'color-olive', 4.5],
  ['color-on-olive-muted', 'color-olive', 4.5],
  ['color-accent-fill', 'color-olive', 3],
  ['color-focus-on-ink', 'color-olive', 3],
  ['color-on-accent', 'color-accent-fill', 4.5],
  ['color-ink', 'color-accent-fill', 4.5],
  ['color-text', 'color-scene-hero', 4.5],
  ['color-text-muted', 'color-scene-hero', 4.5],
  ['color-border', 'color-scene-hero', 3],
  ['color-focus', 'color-scene-hero', 3],
  ['color-text', 'color-scene-budget', 4.5],
  ['color-text-muted', 'color-scene-budget', 4.5],
]

let failed = false
for (const name of ['light', 'dark']) {
  const t = tokens(name)
  for (const [fg, bg, min] of PAIRS) {
    const r = ratio(t[fg], t[bg])
    const ok = r >= min
    failed ||= !ok
    console.log(
      `${ok ? 'ok  ' : 'FAIL'} ${name.padEnd(5)} ${fg} on ${bg}: ${r.toFixed(2)} (min ${min})`,
    )
  }
}
process.exit(failed ? 1 : 0)
