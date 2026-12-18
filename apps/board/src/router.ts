import { createRouter, createWebHistory, type RouteLocationNormalized } from 'vue-router'
import { SCOPE_ROUTES, scopeOfTab, settingsLocation, TOOL_SCOPES } from './lib/settings-scope'
import { rememberTopic } from './lib/last-topic'
import { initSession, session } from './lib/session'

export const router = createRouter({
  history: createWebHistory(),
  // A new page starts at its top; a link to a section goes to it; back and forward return
  // where the page was; a change of tab or filter (same page) does not move.
  scrollBehavior(to, from, saved) {
    if (saved) return saved
    // A "set the key" link: the card scrolls itself into view (ProviderCard).
    if (isKeyLink(to)) return false
    if (to.hash) return { el: to.hash }
    if (to.path === from.path) return false
    return { top: 0 }
  },
  routes: [
    // Signed in: the topics. Signed out: App shows the marketing page instead.
    {
      path: '/',
      name: 'home',
      component: () => import('./views/HomeView.vue'),
      meta: { public: true },
    },
    {
      path: '/profile',
      name: 'profile',
      component: () => import('./views/ProfileView.vue'),
    },
    {
      // Platform admins only: the API answers 404 to anyone else.
      path: '/admin',
      name: 'admin',
      component: () => import('./views/AdminView.vue'),
    },
    {
      path: '/connections',
      name: 'connections',
      component: () => import('./views/ConnectionsView.vue'),
    },
    {
      // Back from Zernio's consent screen ("Connect with Zernio"): must match the redirect
      // URI registered for Glimr's OAuth client (ZERNIO_CALLBACK_PATH in the API).
      path: '/connections/zernio',
      name: 'zernio-callback',
      component: () => import('./views/ZernioCallbackView.vue'),
    },
    {
      // Authorization Path of the Supabase OAuth server (Claude and other MCP clients).
      path: '/oauth/consent',
      name: 'oauth-consent',
      component: () => import('./views/ConsentView.vue'),
    },
    {
      path: '/login',
      name: 'login',
      component: () => import('./views/LoginView.vue'),
      meta: { public: true },
    },
    {
      // The offers and their prices, open to everyone.
      path: '/pricing',
      name: 'pricing',
      component: () => import('./views/PricingView.vue'),
      meta: { public: true },
    },
    {
      // The three tools in detail, open to everyone.
      path: '/how-it-works',
      name: 'how-it-works',
      component: () => import('./views/HowItWorksView.vue'),
      meta: { public: true },
    },
    {
      // Legal pages, open to everyone (content: src/legal/).
      path: '/legal',
      name: 'legal',
      component: () => import('./views/LegalView.vue'),
      props: { doc: 'legal' },
      meta: { public: true },
    },
    {
      path: '/terms',
      name: 'terms',
      component: () => import('./views/LegalView.vue'),
      props: { doc: 'terms' },
      meta: { public: true },
    },
    {
      path: '/privacy',
      name: 'privacy',
      component: () => import('./views/LegalView.vue'),
      props: { doc: 'privacy' },
      meta: { public: true },
    },
    {
      path: '/accessibility',
      name: 'accessibility',
      component: () => import('./views/LegalView.vue'),
      props: { doc: 'accessibility' },
      meta: { public: true },
    },
    {
      path: '/affiliation',
      name: 'affiliates',
      component: () => import('./views/LegalView.vue'),
      props: { doc: 'affiliates' },
      meta: { public: true },
    },
    {
      // Sign-up stays on invitation: people without an account ask for one here.
      path: '/request-access',
      name: 'request-access',
      component: () => import('./views/RequestAccessView.vue'),
      meta: { public: true },
    },
    {
      // Full screen, without the sidebar: the view brings its own header and main.
      path: '/topics/new',
      name: 'new-topic',
      component: () => import('./views/NewTopicView.vue'),
      meta: { chromeless: true },
    },
    {
      // A topic opens on its overview: what to do next, figures, coming publications.
      path: '/t/:topicId',
      name: 'overview',
      component: () => import('./views/OverviewView.vue'),
      props: true,
    },
    {
      // Adjust an existing topic with the assistant: full screen, like the creation.
      path: '/t/:topicId/adjust',
      name: 'adjust',
      component: () => import('./views/AdjustTopicView.vue'),
      props: true,
      meta: { chromeless: true },
    },
    {
      // News watch (curation): items by status.
      path: '/t/:topicId/curation',
      name: 'board',
      component: () => import('./views/BoardView.vue'),
      props: true,
    },
    {
      path: '/t/:topicId/items/:itemId',
      name: 'item',
      component: () => import('./views/ItemView.vue'),
      props: true,
    },
    {
      // Création: the posts written by the person, then one composition.
      path: '/t/:topicId/compose',
      name: 'compose',
      component: () => import('./views/ComposeView.vue'),
      props: true,
    },
    {
      // A series of posts: 'new' for the form, else its plan and its posts.
      path: '/t/:topicId/series/:seriesId',
      name: 'series',
      component: () => import('./views/SeriesView.vue'),
      props: true,
    },
    {
      path: '/t/:topicId/compose/:compositionId',
      name: 'composition',
      component: () => import('./views/CompositionView.vue'),
      props: true,
    },
    {
      // What goes out, for every tool: scheduled posts, history, newsletter.
      path: '/t/:topicId/calendar',
      name: 'calendar',
      component: () => import('./views/CalendarView.vue'),
      props: true,
    },
    {
      path: '/t/:topicId/engagement',
      name: 'engagement',
      component: () => import('./views/EngagementView.vue'),
      props: true,
    },
    {
      // What the tools share (?tab=…). A link to a tool's own tab goes to that tool's page.
      path: '/t/:topicId/settings',
      name: 'settings',
      component: () => import('./views/SettingsView.vue'),
      props: (route) => ({ topicId: route.params.topicId, scope: 'topic' }),
      beforeEnter: (to) => {
        const tab = typeof to.query.tab === 'string' ? to.query.tab : undefined
        const sub = typeof to.query.sub === 'string' ? to.query.sub : undefined
        if (!tab || scopeOfTab(tab) === 'topic') return true
        const { tab: _tab, sub: _sub, ...query } = to.query
        return settingsLocation(String(to.params.topicId), tab, {
          ...(query as Record<string, string>),
          sub,
        })
      },
    },
    // Each tool's own settings, behind the gear of its view.
    ...TOOL_SCOPES.map((scope) => ({
      path: `/t/:topicId/${scope}/settings`,
      name: SCOPE_ROUTES[scope],
      component: () => import('./views/SettingsView.vue'),
      props: (route: RouteLocationNormalized) => ({ topicId: route.params.topicId, scope }),
    })),
    {
      // The installed app's shortcuts (manifest): open a form in the last topic opened.
      path: '/go/:action',
      name: 'shortcut',
      component: () => import('./views/ShortcutView.vue'),
      props: true,
    },
    {
      path: '/:pathMatch(.*)*',
      name: 'not-found',
      component: () => import('./views/NotFoundView.vue'),
      meta: { public: true },
    },
  ],
})

/** Page asked before signing in (e.g. the OAuth consent page), resumed afterwards. */
const REDIRECT_KEY = 'glimr.redirect'

function remember(path: string | null) {
  try {
    if (path) localStorage.setItem(REDIRECT_KEY, path)
    else localStorage.removeItem(REDIRECT_KEY)
  } catch {
    // storage unavailable: the user lands on the home page
  }
}

function recall(): string | null {
  try {
    const path = localStorage.getItem(REDIRECT_KEY)
    // Same-origin paths only.
    return path && path.startsWith('/') && !path.startsWith('//') ? path : null
  } catch {
    return null
  }
}

router.beforeEach(async (to) => {
  await initSession()
  if (!to.meta.public && !session.value) {
    // The magic link opens a new tab: keep the page in localStorage, not in the URL.
    if (to.name !== 'home') remember(to.fullPath)
    return { name: 'login' }
  }
  if (session.value && (to.name === 'login' || to.name === 'home')) {
    const path = recall()
    remember(null)
    if (path) return path
    if (to.name === 'login') return { name: 'home' }
  }
})

/** /connections?key=google: a link to the card of a missing key. */
function isKeyLink(to: { name?: unknown; query: Record<string, unknown> }) {
  return to.name === 'connections' && typeof to.query.key === 'string'
}

/**
 * Move focus to the main heading after each navigation to another page (SPA page change
 * announcement). Within the same page (a tab, a filter, a link to a section), focus stays
 * where the person put it.
 */
router.afterEach((to, from) => {
  if (typeof to.params.topicId === 'string') rememberTopic(to.params.topicId)
  if (from.matched.length && to.path === from.path) return
  // A "set the key" link: the key's own field takes focus, not the heading.
  if (isKeyLink(to)) return
  requestAnimationFrame(() => document.querySelector<HTMLElement>('main h1')?.focus())
})
