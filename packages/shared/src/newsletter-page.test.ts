import { describe, expect, it } from 'vitest'
import {
  checkSignupForm,
  GLIMR_MENTION_URL,
  isEmailAddress,
  isPageSlug,
  linkLabel,
  renderIssuePage,
  renderNewsletterPage,
  suggestPageSlug,
  textOn,
  type NewsletterPageInput,
} from './newsletter-page'
import { planFeatures } from './plans'

const base: NewsletterPageInput = {
  lang: 'fr',
  root: 'https://glimr.cc/n/veille-a11y',
  title: 'Veille a11y',
  description: 'Le meilleur de l’accessibilité, chaque vendredi.',
  timezone: 'Europe/Luxembourg',
  langs: [
    { lang: 'fr', name: 'Français' },
    { lang: 'en', name: 'English' },
  ],
  look: null,
  mention: true,
  footer: '',
  signup: { provider: 'brevo', privacyUrl: '', shownAt: 1_000, state: null },
  issues: [{ id: 'abc', sent_at: '2026-12-04T07:00:00Z', item_count: 12 }],
}

describe('page address', () => {
  it('takes lowercase words joined by hyphens', () => {
    expect(isPageSlug('veille-a11y')).toBe(true)
    expect(isPageSlug('Veille')).toBe(false)
    expect(isPageSlug('a-')).toBe(false)
    expect(isPageSlug('ab')).toBe(false)
    expect(isPageSlug('admin')).toBe(false)
  })

  it('suggests one from a name', () => {
    expect(suggestPageSlug('Veille accessibilité !')).toBe('veille-accessibilite')
  })
})

describe('sign-up form checks', () => {
  const now = 1_000_000_000
  it('refuses a filled trap, a form sent too fast or too old', () => {
    expect(checkSignupForm({ trap: 'https://spam', shownAt: String(now - 10_000) }, now)).toBe(
      'trap',
    )
    expect(checkSignupForm({ shownAt: String(now - 1_000) }, now)).toBe('too_fast')
    expect(checkSignupForm({ shownAt: String(now - 8 * 86_400_000) }, now)).toBe('stale')
    expect(checkSignupForm({ shownAt: 'nope' }, now)).toBe('stale')
    expect(checkSignupForm({ trap: '', shownAt: String(now - 10_000) }, now)).toBe('ok')
  })

  it('checks the shape of an address', () => {
    expect(isEmailAddress('a@b.co')).toBe(true)
    expect(isEmailAddress('a b@c.co')).toBe(false)
    expect(isEmailAddress('a@b')).toBe(false)
  })
})

describe('plan features', () => {
  it('drops the Glimr line from Pro, brands the page from Essential', () => {
    expect(planFeatures('own_keys')).toMatchObject({
      page_branding: false,
      custom_domain: false,
      glimr_mention: true,
    })
    expect(planFeatures('essential').page_branding).toBe(true)
    expect(planFeatures('pro')).toMatchObject({ custom_domain: true, glimr_mention: false })
    expect(planFeatures('unknown')).toEqual(planFeatures('own_keys'))
  })
})

describe('newsletter page', () => {
  it('renders the name, the form, the archive and the Glimr line', () => {
    const html = renderNewsletterPage(base)
    expect(html).toContain('<html lang="fr">')
    expect(html).toContain('<h1>Veille a11y</h1>')
    expect(html).toContain('action="https://glimr.cc/n/veille-a11y/fr/subscribe"')
    expect(html).toContain('name="website"')
    expect(html).toContain('name="t" value="1000"')
    expect(html).toContain('href="https://glimr.cc/n/veille-a11y/fr/issues/abc"')
    expect(html).toContain('12 liens')
    expect(html).toContain(`href="${GLIMR_MENTION_URL}"`)
    expect(html).toContain('Proposé avec soin par Glimr.cc')
    expect(html).toContain('hreflang="en" lang="en">English')
    // Neutral look: no person's images.
    expect(html).not.toContain('<img')
  })

  it('shows the branding and hides the Glimr line when the offer allows', () => {
    const html = renderNewsletterPage({
      ...base,
      mention: false,
      look: {
        logoUrl: 'https://e.org/logo.png',
        accentColor: '#003366',
        coverUrl: 'https://e.org/cover.jpg',
        links: ['https://www.linkedin.com/in/someone', 'https://e.org'],
      },
    })
    expect(html).toContain('<img class="cover" src="https://e.org/cover.jpg" alt="">')
    expect(html).toContain('--button:#003366;--button-text:#ffffff')
    expect(html).toContain('<meta property="og:image" content="https://e.org/cover.jpg">')
    expect(html).toContain('>LinkedIn</a>')
    expect(html).not.toContain('Glimr.cc')
  })

  it('escapes what the person wrote and marks texts Glimr has not in the page language', () => {
    const html = renderNewsletterPage({
      ...base,
      lang: 'de',
      title: '<script>x</script>',
      langs: [{ lang: 'de', name: 'Deutsch' }],
    })
    expect(html).not.toContain('<script>x')
    expect(html).toContain('<button type="submit" lang="en">Subscribe</button>')
  })

  it('reports the outcome of a sign-up', () => {
    const html = renderNewsletterPage({ ...base, signup: { ...base.signup!, state: 'invalid' } })
    expect(html).toContain('role="status" data-tone="error"')
    expect(renderNewsletterPage({ ...base, signup: null })).not.toContain('<form')
  })
})

describe('issue page', () => {
  it('lists the links of the issue, titles marked with their language', () => {
    const html = renderIssuePage({
      ...base,
      issue: {
        ...base.issues[0]!,
        items: [
          { title: 'WCAG 2.2', url: 'https://w3.org/x', summary: 'Résumé.', source_lang: 'en' },
        ],
      },
    })
    expect(html).toContain('<a href="https://w3.org/x" lang="en">WCAG 2.2</a>')
    expect(html).toContain('<title>Veille a11y, 4 décembre 2026</title>')
    expect(html).toContain('Tous les envois')
  })
})

describe('helpers', () => {
  it('picks a readable text color for any accent', () => {
    expect(textOn('#ffc72c')).toBe('#141414')
    expect(textOn('#003366')).toBe('#ffffff')
  })

  it('names links after their network', () => {
    expect(linkLabel('https://bsky.app/profile/x')).toBe('Bluesky')
    expect(linkLabel('https://www.example.org/a')).toBe('example.org')
  })
})

describe('custom hostnames', () => {
  it('takes a subdomain, never a bare domain nor Glimr’s names', async () => {
    const { isCustomHostname, isGlimrHost } = await import('./newsletter-page')
    expect(isCustomHostname('news.example.com')).toBe(true)
    expect(isCustomHostname('example.com')).toBe(false)
    expect(isCustomHostname('News.example.com')).toBe(false)
    expect(isCustomHostname('x.glimr.cc')).toBe(false)
    expect(isCustomHostname('a..b.com')).toBe(false)
    expect(isGlimrHost('glimr.cc')).toBe(true)
    expect(isGlimrHost('glimr.someone.workers.dev')).toBe(true)
    expect(isGlimrHost('localhost:8787')).toBe(true)
    expect(isGlimrHost('news.example.com')).toBe(false)
  })
})
