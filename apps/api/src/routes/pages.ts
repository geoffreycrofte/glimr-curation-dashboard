import {
  canonicalLang,
  checkSignupForm,
  isPageSlug,
  langName,
  nameIn,
  parseTopicConfig,
  planFeatures,
  renderIssuePage,
  renderNewsletterPage,
  SIGNUP_STATES,
  SIGNUP_TRAP_FIELD,
  type DigestItem,
  type Lang,
  type PageFrame,
  type PageIssue,
  type SignupState,
  type TopicConfig,
} from '@glimr/shared'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { Hono, type Context } from 'hono'
import type { Env } from '../env'

interface PageRow {
  name_fr: string
  name_en: string
  plan: string
  /** Settings the page shows, as stored (read through parseTopicConfig). */
  config: unknown
  has_key: boolean
  issues: (PageIssue & { lang: string })[]
}

interface IssueRow {
  issue: PageIssue & { lang: string }
  items: DigestItem[]
}

type PageContext = Context<{ Bindings: Env }>

const html = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      // The form carries the time it was shown (robot check): never served from a cache.
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      // No script on these pages; images may come from anywhere in https (logo, cover).
      'Content-Security-Policy':
        "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  })

const notFound = () =>
  new Response('Not found', {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  })

/** Anonymous client: the publishable key, and functions that return only what pages show. */
function anonDb(env: Env): SupabaseClient {
  return createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

async function loadPage(db: SupabaseClient, slug: string): Promise<PageRow | null> {
  if (!isPageSlug(slug)) return null
  const { data, error } = await db.rpc('newsletter_page', { p_slug: slug })
  if (error) throw error
  const row = (data as PageRow | null) ?? null
  // The newsletter comes with Essential and above: on a smaller offer, no public page.
  return row && planFeatures(row.plan).newsletter ? row : null
}

/** Languages that have a page: the topic writes in them and a list is chosen for them. */
export function pageLangs(config: TopicConfig): Lang[] {
  return config.output_langs.filter((lang) => !!config.newsletter.lists[lang])
}

/** Sign-ups are possible: the service's key is there, and Brevo has its confirmation email. */
function takesSignups(row: PageRow, config: TopicConfig): boolean {
  if (!row.has_key) return false
  return config.newsletter.provider === 'sendfox' || !!config.page.brevo_doi_template_id
}

const capitalize = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1)

function frame(
  row: PageRow,
  config: TopicConfig,
  lang: Lang,
  root: string,
  state: SignupState | null,
): PageFrame {
  const features = planFeatures(row.plan)
  const { newsletter, page } = config
  return {
    lang,
    root,
    title: newsletter.title[lang] || nameIn(row, lang),
    description: page.description[lang] ?? '',
    timezone: config.schedule.timezone,
    langs: pageLangs(config).map((l) => ({ lang: l, name: capitalize(langName(l, l)) })),
    look: features.page_branding
      ? {
          logoUrl: newsletter.logo_url,
          accentColor: newsletter.accent_color,
          coverUrl: page.cover_url,
          links: page.links,
        }
      : null,
    mention: features.glimr_mention,
    footer: newsletter.footer[lang] ?? '',
    signup: takesSignups(row, config)
      ? {
          provider: newsletter.provider,
          privacyUrl: page.privacy_url,
          shownAt: Date.now(),
          state,
        }
      : null,
  }
}

function signupState(c: PageContext): SignupState | null {
  const value = c.req.query('signup')
  return (SIGNUP_STATES as readonly string[]).includes(value ?? '') ? (value as SignupState) : null
}

/**
 * A newsletter page under `root` (https://glimr.cc/n/<slug>, or the person's own domain):
 * `rest` is what follows the root. Shared by the /n/ routes and, later, custom domains.
 */
export async function servePage(c: PageContext, slug: string, root: string, rest: string) {
  const db = anonDb(c.env)
  const row = await loadPage(db, slug)
  if (!row) return notFound()
  const config = parseTopicConfig(row.config)
  const langs = pageLangs(config)
  if (!langs.length) return notFound()

  const parts = rest.split('/').filter(Boolean)
  // The root leads to the first language of the topic that has a page.
  if (!parts.length) return c.redirect(`${root}/${langs[0]}`, 302)
  const lang = canonicalLang(parts[0]!)
  if (!lang || !langs.includes(lang)) return notFound()
  // Tags are written in canonical form in addresses (pt-br → pt-BR).
  if (lang !== parts[0]) return c.redirect(`${root}/${[lang, ...parts.slice(1)].join('/')}`, 301)

  if (c.req.method === 'POST') {
    if (parts.length !== 2 || parts[1] !== 'subscribe') return notFound()
    return subscribe(c, db, slug, root, lang, row, config)
  }
  if (parts.length === 1) {
    const issues = row.issues.filter((i) => i.lang === lang)
    return html(renderNewsletterPage({ ...frame(row, config, lang, root, signupState(c)), issues }))
  }
  if (parts.length === 3 && parts[1] === 'issues' && /^[0-9a-f-]{36}$/i.test(parts[2]!)) {
    const { data, error } = await db.rpc('newsletter_page_issue', {
      p_slug: slug,
      p_issue_id: parts[2],
    })
    if (error) throw error
    const issue = data as IssueRow | null
    if (!issue || issue.issue.lang !== lang) return notFound()
    return html(
      renderIssuePage({
        ...frame(row, config, lang, root, signupState(c)),
        issue: { ...issue.issue, items: issue.items },
      }),
    )
  }
  return notFound()
}

async function subscribe(
  c: PageContext,
  db: SupabaseClient,
  slug: string,
  root: string,
  lang: Lang,
  row: PageRow,
  config: TopicConfig,
) {
  const back = (state: SignupState) => c.redirect(`${root}/${lang}?signup=${state}#signup`, 303)
  if (!takesSignups(row, config)) return notFound()
  const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>)
  const field = (name: string) => (typeof form[name] === 'string' ? (form[name] as string) : '')
  const done: SignupState = config.newsletter.provider === 'brevo' ? 'confirm' : 'subscribed'

  const check = checkSignupForm({ trap: field(SIGNUP_TRAP_FIELD), shownAt: field('t') })
  // A robot that filled the trap is told it worked, so it learns nothing.
  if (check === 'trap') return back(done)
  if (check !== 'ok') return back('error')

  const { data: signupId, error } = await db.rpc('request_page_signup', {
    p_slug: slug,
    p_lang: lang,
    p_email: field('email'),
  })
  if (error) {
    if (error.message === 'invalid_email') return back('invalid')
    if (error.message === 'rate_limited') return back('limit')
    if (error.message === 'page_not_found') return notFound()
    throw error
  }
  await c.env.JOBS.send({ type: 'page-signup', signupId: signupId as string, pageRoot: root })
  return back(done)
}

/** Public newsletter pages, without sign-in: glimr.cc/n/<slug>/<lang>… */
export const pages = new Hono<{ Bindings: Env }>().on(
  ['GET', 'HEAD', 'POST'],
  ['/n/:slug', '/n/:slug/*'],
  (c) => {
    const slug = c.req.param('slug')
    const origin = new URL(c.req.url).origin
    const rest = c.req.path.slice(`/n/${slug}`.length)
    return servePage(c, slug, `${origin}/n/${slug}`, rest)
  },
)

/**
 * Requests on a person's own domain (Pro, Cloudflare for SaaS): the page whose active
 * domain it is, at the root of that domain (news.example.com/fr, /fr/issues/…).
 */
export const customDomainPages = new Hono<{ Bindings: Env }>().on(
  ['GET', 'HEAD', 'POST'],
  '*',
  async (c) => {
    const url = new URL(c.req.url)
    const { data: slug, error } = await anonDb(c.env).rpc('page_slug_for_host', {
      p_host: url.hostname,
    })
    if (error) throw error
    if (typeof slug !== 'string') return notFound()
    return servePage(c, slug, url.origin, url.pathname)
  },
)
