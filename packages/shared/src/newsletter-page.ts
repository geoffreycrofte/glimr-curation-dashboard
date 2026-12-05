/**
 * Public page of a newsletter, rendered by the Worker (no JavaScript): what the newsletter
 * is, a sign-up form and the past issues, one page per language. Link previews on the
 * networks read these tags, so the page is plain HTML, not the board's single-page app.
 */
import { escapeHtml, type DigestItem } from './digest'
import { uiLangFor, type Lang, type UiLang } from './langs'
import type { NewsletterProvider } from './providers'

/** Readable address of a page: glimr.cc/n/<slug>. Lowercase words joined by hyphens. */
export const PAGE_SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const PAGE_SLUG_MIN = 3
export const PAGE_SLUG_MAX = 60
/** Addresses Glimr keeps for itself or that would confuse a reader. */
const RESERVED_SLUGS = new Set(['admin', 'api', 'app', 'glimr', 'help', 'new', 'www', 'support'])

export function isPageSlug(slug: string): boolean {
  return (
    slug.length >= PAGE_SLUG_MIN &&
    slug.length <= PAGE_SLUG_MAX &&
    PAGE_SLUG_PATTERN.test(slug) &&
    !RESERVED_SLUGS.has(slug)
  )
}

/** Suggested address from a newsletter or topic name: "Veille accessibilité" → "veille-accessibilite". */
export function suggestPageSlug(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, PAGE_SLUG_MAX)
    .replace(/-+$/g, '')
}

/** Where the Glimr line leads; the source tells Glimr's statistics where visitors came from. */
export const GLIMR_MENTION_URL = 'https://glimr.cc/?utm_source=newsletter-pages'

// ---------------------------------------------------------------------------
// Sign-up protection (first layer, no third party): a field only robots fill, a minimum
// time between showing the form and sending it, and limits in the database.
// ---------------------------------------------------------------------------

/** Name of the hidden field: people never see it, robots that fill every field do. */
export const SIGNUP_TRAP_FIELD = 'website'
/** Under this many seconds after the page was shown, nobody has typed an address. */
export const SIGNUP_MIN_SECONDS = 3
/** A form older than this was kept open for days, or its time was made up. */
export const SIGNUP_MAX_AGE_DAYS = 7

export type SignupCheck = 'ok' | 'trap' | 'too_fast' | 'stale'

export function checkSignupForm(
  fields: { trap?: string | null; shownAt?: string | null },
  now = Date.now(),
): SignupCheck {
  if (fields.trap?.trim()) return 'trap'
  const shownAt = Number(fields.shownAt)
  if (!Number.isFinite(shownAt) || shownAt <= 0) return 'stale'
  const age = now - shownAt
  if (age < SIGNUP_MIN_SECONDS * 1000) return 'too_fast'
  if (age > SIGNUP_MAX_AGE_DAYS * 86_400_000) return 'stale'
  return 'ok'
}

/** A plausible address: one @, a dot in the domain, no spaces. The service checks the rest. */
export function isEmailAddress(value: string): boolean {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
}

/** Outcome of a sign-up, shown on the page after the form was sent (?signup=…). */
export const SIGNUP_STATES = [
  'confirm',
  'subscribed',
  'confirmed',
  'invalid',
  'limit',
  'error',
] as const
export type SignupState = (typeof SIGNUP_STATES)[number]

// ---------------------------------------------------------------------------
// Texts
// ---------------------------------------------------------------------------

interface PageTexts {
  emailLabel: string
  submit: string
  /** {name}: the newsletter's name. */
  consent: string
  privacy: string
  archive: string
  noIssue: string
  /** {count}: links in the issue. */
  links: string
  link: string
  back: string
  languages: string
  elsewhere: string
  mention: string
  subscribeTitle: string
  skip: string
  states: Record<SignupState, string>
}

/** Fixed texts of the page, in the reader's language when Glimr has it (else English). */
export const PAGE_STRINGS: Record<UiLang, PageTexts> = {
  fr: {
    emailLabel: 'Votre adresse e-mail',
    submit: 'S’inscrire',
    consent:
      'En vous inscrivant, vous acceptez de recevoir {name} par e-mail. Chaque envoi contient un lien de désinscription.',
    privacy: 'Politique de confidentialité',
    archive: 'Les envois précédents',
    noIssue: 'Le premier envoi arrive bientôt.',
    links: '{count} liens',
    link: '1 lien',
    back: 'Tous les envois',
    languages: 'Autres langues',
    elsewhere: 'Ailleurs',
    mention: 'Proposé avec soin par Glimr.cc',
    subscribeTitle: 'S’inscrire à la newsletter',
    skip: 'Aller au contenu',
    states: {
      confirm:
        'Presque fini\u00a0: ouvrez l’e-mail de confirmation que nous venons de vous envoyer.',
      subscribed: 'C’est fait\u00a0: vous recevrez le prochain envoi.',
      confirmed: 'Merci, votre inscription est confirmée.',
      invalid: 'Cette adresse e-mail ne semble pas valide. Vérifiez-la et réessayez.',
      limit: 'Trop d’inscriptions en peu de temps. Réessayez dans un moment.',
      error: 'L’inscription n’a pas pu aboutir. Réessayez dans un moment.',
    },
  },
  en: {
    emailLabel: 'Your email address',
    submit: 'Subscribe',
    consent:
      'By subscribing, you agree to receive {name} by email. Every issue has an unsubscribe link.',
    privacy: 'Privacy policy',
    archive: 'Past issues',
    noIssue: 'The first issue is coming soon.',
    links: '{count} links',
    link: '1 link',
    back: 'All issues',
    languages: 'Other languages',
    elsewhere: 'Elsewhere',
    mention: 'Brought to you with care by Glimr.cc',
    subscribeTitle: 'Subscribe to the newsletter',
    skip: 'Skip to content',
    states: {
      confirm: 'Almost done: open the confirmation email we just sent you.',
      subscribed: 'Done: you will receive the next issue.',
      confirmed: 'Thank you, your subscription is confirmed.',
      invalid: 'This email address does not look valid. Check it and try again.',
      limit: 'Too many sign-ups in a short time. Try again in a moment.',
      error: 'The sign-up did not go through. Try again in a moment.',
    },
  },
}

// French typography: the narrow no-break space before ":" in the messages above.
for (const key of Object.keys(PAGE_STRINGS.fr.states) as SignupState[])
  PAGE_STRINGS.fr.states[key] = PAGE_STRINGS.fr.states[key].replace(/ :/g, ' :')

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

export interface PageIssue {
  id: string
  sent_at: string
  item_count: number
}

export interface PageLook {
  /** https image above the name; decorative (the name follows as text). */
  logoUrl: string
  accentColor: string
  coverUrl: string
  links: string[]
}

export interface PageFrame {
  lang: Lang
  /** Absolute address of the page's root: https://glimr.cc/n/slug, or https://news.site.com. */
  root: string
  /** Name of the newsletter in `lang`. */
  title: string
  description: string
  timezone: string
  /** Every language that has a page, `lang` included, with its name written in itself. */
  langs: { lang: Lang; name: string }[]
  /** Offers with page branding: the person's look; otherwise Glimr's neutral one. */
  look: PageLook | null
  /** The Glimr line at the bottom (offers below Pro). */
  mention: boolean
  /** Footer written by the person for the newsletter, in `lang`. */
  footer: string
  /** Sign-up form; null when the service cannot take sign-ups (no key, no Brevo template). */
  signup: {
    provider: NewsletterProvider
    privacyUrl: string
    /** Time the page was rendered (ms), sent back with the form. */
    shownAt: number
    state: SignupState | null
  } | null
}

export interface NewsletterPageInput extends PageFrame {
  issues: PageIssue[]
}

export interface IssuePageInput extends PageFrame {
  issue: PageIssue & { items: DigestItem[] }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const DEFAULT_ACCENT = '#ffc72c'

/** Relative luminance (WCAG 2.2). */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * Text color on a button of the accent color: black or white, whichever contrasts more.
 * One of the two always reaches 4.5:1, whatever the color the person chose.
 */
export function textOn(hex: string): '#141414' | '#ffffff' {
  const l = luminance(hex)
  const onDark = 1.05 / (l + 0.05)
  const onLight = (l + 0.05) / (luminance('#141414') + 0.05)
  return onLight >= onDark ? '#141414' : '#ffffff'
}

const KNOWN_SITES: [RegExp, string][] = [
  [/(^|\.)linkedin\.com$/, 'LinkedIn'],
  [/(^|\.)bsky\.app$/, 'Bluesky'],
  [/(^|\.)youtube\.com$|(^|\.)youtu\.be$/, 'YouTube'],
  [/(^|\.)instagram\.com$/, 'Instagram'],
  [/(^|\.)facebook\.com$/, 'Facebook'],
  [/(^|\.)threads\.(net|com)$/, 'Threads'],
  [/(^|\.)github\.com$/, 'GitHub'],
  [/(^|\.)x\.com$|(^|\.)twitter\.com$/, 'X'],
  [/(^|\.)tiktok\.com$/, 'TikTok'],
]

/** Name of a link: the network it leads to, else its host. */
export function linkLabel(url: string): string {
  const host = hostOf(url)
  return KNOWN_SITES.find(([re]) => re.test(host))?.[1] ?? host
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** Texts for `lang`, and the language to mark them with when Glimr has no text in it. */
function texts(lang: Lang) {
  const ui = uiLangFor(lang)
  return { s: PAGE_STRINGS[ui], mark: ui === lang.split('-')[0] ? '' : ` lang="${ui}"` }
}

function paragraphs(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('\n')
}

const fill = (text: string, values: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (m, key: string) => values[key] ?? m)

function issueDate(issue: PageIssue, lang: Lang, timezone: string): string {
  return new Intl.DateTimeFormat(lang, { dateStyle: 'long', timeZone: timezone }).format(
    new Date(issue.sent_at),
  )
}

function styles(look: PageLook | null): string {
  const accent = look && /^#[0-9a-f]{6}$/i.test(look.accentColor) ? look.accentColor : null
  // Neutral look: Glimr's cream page and a dark button. Branded: the accent on the band,
  // the marks and the button (its text color is picked for contrast).
  const button = accent ?? '#141414'
  return `:root{--ink:#141414;--muted:#5f5a4e;--line:#e6e1d3;--page:#f6f3ea;--card:#ffffff;--link:#5c4300;--accent:${accent ?? DEFAULT_ACCENT};--button:${button};--button-text:${textOn(button)};color-scheme:light}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--page);color:var(--ink);font:1.0625rem/1.6 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
a{color:var(--link);text-decoration:underline;text-underline-offset:.15em}
a:hover{text-decoration-thickness:2px}
:focus-visible{outline:3px solid var(--ink);outline-offset:3px}
.skip{position:absolute;left:-9999px}
.skip:focus{left:1rem;top:1rem;background:var(--card);padding:.5rem 1rem;z-index:1}
.wrap{max-width:42rem;margin:0 auto;padding:1.5rem 1rem 3rem}
.card{background:var(--card);border-radius:16px;border-top:6px solid var(--accent);overflow:hidden}
.cover{display:block;width:100%;height:auto;max-height:18rem;object-fit:cover}
.head{padding:1.75rem 1.75rem 0}
.logo{display:block;max-width:10rem;max-height:5rem;width:auto;height:auto;margin:0 0 1rem}
h1{margin:0;font-size:clamp(1.875rem,6vw,2.5rem);line-height:1.15}
h2{margin:0 0 .75rem;font-size:1.375rem;line-height:1.3}
.lead{color:var(--ink)}
.lead p{margin:1rem 0 0}
.block{padding:1.5rem 1.75rem;border-top:1px solid var(--line)}
.head+.block{margin-top:1.5rem}
form{display:grid;gap:.75rem}
label{font-weight:650}
.row{display:flex;flex-wrap:wrap;gap:.75rem}
input[type=email]{flex:1 1 16rem;min-height:2.875rem;padding:.5rem .875rem;border:2px solid #77705f;border-radius:10px;font:inherit;color:inherit;background:#fff}
button{min-height:2.875rem;padding:.5rem 1.375rem;border:0;border-radius:999px;background:var(--button);color:var(--button-text);font:inherit;font-weight:700;cursor:pointer}
button:hover{filter:brightness(.92)}
.trap{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.small{font-size:.9375rem;color:var(--muted)}
.small p{margin:0}
.state{margin:0 0 .5rem;padding:.75rem 1rem;border-radius:10px;background:#eef6ee;border-left:4px solid #1f7a3a}
.state[data-tone=error]{background:#fbeeee;border-left-color:#b3261e}
ul.issues,ul.items{list-style:none;margin:0;padding:0}
ul.issues li{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:.25rem 1rem;padding:.625rem 0;border-top:1px solid var(--line)}
ul.issues li:first-child{border-top:0}
ul.items li{padding:.25rem 0 .25rem 1rem;border-left:4px solid var(--accent);margin:1.5rem 0 0}
ul.items h2{font-size:1.1875rem;margin:0 0 .5rem}
ul.items h2 a{color:var(--ink)}
ul.items p{margin:0 0 .5rem}
ul.items p:last-child{margin:0}
.meta{font-size:.875rem;color:var(--muted)}
nav ul{display:flex;flex-wrap:wrap;gap:.5rem 1.25rem;list-style:none;margin:0;padding:0}
.foot{padding:1.5rem 1.75rem;border-top:1px solid var(--line);font-size:.9375rem;color:var(--muted)}
.foot p{margin:0 0 .5rem}
.mention{margin:1.5rem 0 0;text-align:center;font-size:.875rem;color:var(--muted)}
.mention a{color:var(--muted)}
@media (prefers-reduced-motion:no-preference){a,button{transition:filter .15s}}`
}

function signupBlock(frame: PageFrame, headingId: string): string {
  const signup = frame.signup
  if (!signup) return ''
  const { s, mark } = texts(frame.lang)
  const action = `${frame.root}/${frame.lang}/subscribe`
  const state = signup.state
  const message = state
    ? `<p class="state" role="status"${['invalid', 'limit', 'error'].includes(state) ? ' data-tone="error"' : ''}${mark}>${escapeHtml(s.states[state])}</p>\n`
    : ''
  const consent = fill(escapeHtml(s.consent), { name: escapeHtml(frame.title) })
  const privacy = /^https?:\/\//.test(signup.privacyUrl)
    ? ` <a href="${escapeHtml(signup.privacyUrl)}"${mark}>${escapeHtml(s.privacy)}</a>`
    : ''
  return `<section class="block" id="signup" aria-labelledby="${headingId}">
<h2 id="${headingId}"${mark}>${escapeHtml(s.subscribeTitle)}</h2>
${message}<form method="post" action="${escapeHtml(action)}">
<label for="email"${mark}>${escapeHtml(s.emailLabel)}</label>
<div class="row">
<input id="email" name="email" type="email" autocomplete="email" required aria-describedby="consent">
<button type="submit"${mark}>${escapeHtml(s.submit)}</button>
</div>
<div class="trap" aria-hidden="true"><label for="${SIGNUP_TRAP_FIELD}">Website</label><input id="${SIGNUP_TRAP_FIELD}" name="${SIGNUP_TRAP_FIELD}" type="text" tabindex="-1" autocomplete="off"></div>
<input type="hidden" name="t" value="${signup.shownAt}">
<div class="small" id="consent"><p${mark}>${consent}${privacy}</p></div>
</form>
</section>`
}

function frameHtml(frame: PageFrame, main: string, opts: { pageTitle: string; path: string }) {
  const { s, mark } = texts(frame.lang)
  const look = frame.look
  const url = `${frame.root}${opts.path}`
  const image = look?.coverUrl || look?.logoUrl || ''
  const alternates = frame.langs
    .map(
      (l) =>
        `<link rel="alternate" hreflang="${l.lang}" href="${escapeHtml(`${frame.root}/${l.lang}`)}">`,
    )
    .join('\n')
  const otherLangs = frame.langs.filter((l) => l.lang !== frame.lang)
  const langNav = otherLangs.length
    ? `<nav class="block" aria-labelledby="langs"><h2 id="langs" class="small"${mark}>${escapeHtml(s.languages)}</h2><ul>${otherLangs
        .map(
          (l) =>
            `<li><a href="${escapeHtml(`${frame.root}/${l.lang}`)}" hreflang="${l.lang}" lang="${l.lang}">${escapeHtml(l.name)}</a></li>`,
        )
        .join('')}</ul></nav>\n`
    : ''
  const links = look?.links.length
    ? `<nav class="block" aria-labelledby="elsewhere"><h2 id="elsewhere" class="small"${mark}>${escapeHtml(s.elsewhere)}</h2><ul>${look.links
        .map(
          (l) =>
            `<li><a href="${escapeHtml(l)}" rel="me noopener">${escapeHtml(linkLabel(l))}</a></li>`,
        )
        .join('')}</ul></nav>\n`
    : ''
  const footer = frame.footer.trim()
    ? `<footer class="foot">${paragraphs(frame.footer)}</footer>\n`
    : ''
  const mention = frame.mention
    ? `<p class="mention"><a href="${GLIMR_MENTION_URL}"${mark}>${escapeHtml(s.mention)}</a></p>\n`
    : ''
  return `<!doctype html>
<html lang="${frame.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(opts.pageTitle)}</title>
<meta name="description" content="${escapeHtml(frame.description)}">
<link rel="canonical" href="${escapeHtml(url)}">
${alternates}
<meta property="og:type" content="website">
<meta property="og:url" content="${escapeHtml(url)}">
<meta property="og:title" content="${escapeHtml(opts.pageTitle)}">
<meta property="og:description" content="${escapeHtml(frame.description)}">
<meta property="og:locale" content="${frame.lang.replace('-', '_')}">
${image ? `<meta property="og:image" content="${escapeHtml(image)}">\n<meta name="twitter:card" content="summary_large_image">` : '<meta name="twitter:card" content="summary">'}
<style>${styles(look)}</style>
</head>
<body>
<a class="skip" href="#main"${mark}>${escapeHtml(s.skip)}</a>
<div class="wrap">
<main id="main" class="card">
${main}
${langNav}${links}${footer}</main>
${mention}</div>
</body>
</html>`
}

function headHtml(frame: PageFrame, heading: 'h1' | 'p'): string {
  const look = frame.look
  const cover = look?.coverUrl
    ? `<img class="cover" src="${escapeHtml(look.coverUrl)}" alt="">\n`
    : ''
  const logo = look?.logoUrl ? `<img class="logo" src="${escapeHtml(look.logoUrl)}" alt="">\n` : ''
  const name =
    heading === 'h1'
      ? `<h1>${escapeHtml(frame.title)}</h1>`
      : `<p><a href="${escapeHtml(`${frame.root}/${frame.lang}`)}"><strong>${escapeHtml(frame.title)}</strong></a></p>`
  return `${cover}<header class="head">
${logo}${name}
${heading === 'h1' && frame.description ? `<div class="lead">${paragraphs(frame.description)}</div>` : ''}
</header>`
}

/** Home page of a language: the newsletter, the sign-up form and the past issues. */
export function renderNewsletterPage(input: NewsletterPageInput): string {
  const { s, mark } = texts(input.lang)
  const count = (n: number) => (n === 1 ? s.link : fill(s.links, { count: String(n) }))
  const issues = input.issues.length
    ? `<ul class="issues">${input.issues
        .map(
          (issue) =>
            `<li><a href="${escapeHtml(`${input.root}/${input.lang}/issues/${issue.id}`)}">${escapeHtml(issueDate(issue, input.lang, input.timezone))}</a><span class="meta"${mark}>${escapeHtml(count(issue.item_count))}</span></li>`,
        )
        .join('\n')}</ul>`
    : `<p class="small"${mark}>${escapeHtml(s.noIssue)}</p>`
  const main = `${headHtml(input, 'h1')}
${signupBlock(input, 'signup-title')}
<section class="block" aria-labelledby="archive"><h2 id="archive"${mark}>${escapeHtml(s.archive)}</h2>
${issues}
</section>`
  return frameHtml(input, main, { pageTitle: input.title, path: `/${input.lang}` })
}

/** One past issue: its links and summaries, then the sign-up form again. */
export function renderIssuePage(input: IssuePageInput): string {
  const { s, mark } = texts(input.lang)
  const date = issueDate(input.issue, input.lang, input.timezone)
  const items = input.issue.items
    .map((item) => {
      const titleLang =
        item.source_lang && item.source_lang !== input.lang
          ? ` lang="${escapeHtml(item.source_lang)}"`
          : ''
      return `<li><h2><a href="${escapeHtml(item.url)}"${titleLang}>${escapeHtml(item.title)}</a></h2>
<p>${escapeHtml(item.summary)}</p>
<p class="meta">${escapeHtml(hostOf(item.url))}</p></li>`
    })
    .join('\n')
  const main = `${headHtml(input, 'p')}
<section class="block" aria-labelledby="issue-title">
<h1 id="issue-title">${escapeHtml(date)}</h1>
<p><a href="${escapeHtml(`${input.root}/${input.lang}`)}"${mark}>${escapeHtml(s.back)}</a></p>
<ul class="items">${items}</ul>
</section>
${signupBlock(input, 'signup-title')}`
  return frameHtml(input, main, {
    pageTitle: `${input.title}, ${date}`,
    path: `/${input.lang}/issues/${input.issue.id}`,
  })
}

// ---------------------------------------------------------------------------
// Custom domains (Pro): the page at news.example.com, through Cloudflare for SaaS.
// ---------------------------------------------------------------------------

/** Glimr's own zone, where custom hostnames are created. */
export const GLIMR_ZONE = 'glimr.cc'
/** What a person points their domain at (CNAME), a proxied name of Glimr's zone. */
export const CUSTOM_DOMAIN_TARGET = 'pages.glimr.cc'

/**
 * A hostname a person may use: lowercase labels, at least a subdomain (news.example.com:
 * the root of a domain cannot point to Glimr with a CNAME), never Glimr's own names.
 */
export function isCustomHostname(value: string): boolean {
  const host = value.trim().toLowerCase().replace(/\.$/, '')
  if (host.length > 253 || host !== value) return false
  const labels = host.split('.')
  if (labels.length < 3) return false
  if (!labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return false
  if (!/[a-z]/.test(labels.at(-1)!)) return false
  return host !== GLIMR_ZONE && !host.endsWith(`.${GLIMR_ZONE}`)
}

/** Hostnames that serve Glimr itself (the board, its API): never a custom domain. */
export function isGlimrHost(host: string): boolean {
  const name = host.toLowerCase().split(':')[0]!
  return (
    name === GLIMR_ZONE ||
    name.endsWith(`.${GLIMR_ZONE}`) ||
    name.endsWith('.workers.dev') ||
    name === 'localhost' ||
    /^[\d.]+$/.test(name) ||
    name.startsWith('[')
  )
}

export const PAGE_DOMAIN_STATUSES = ['pending', 'active', 'failed', 'removing'] as const
export type PageDomainStatus = (typeof PAGE_DOMAIN_STATUSES)[number]

/** A record the person adds at their DNS host. */
export interface DnsRecord {
  type: 'CNAME' | 'TXT'
  name: string
  value: string
}

/** Custom domain of a newsletter page, as the board shows it. */
export interface PageDomain {
  topic_id: string
  hostname: string
  status: PageDomainStatus
  /** Records to add: the CNAME to Glimr, and the TXT that proves the domain is theirs. */
  records: DnsRecord[]
  error: string | null
  checked_at: string | null
}
