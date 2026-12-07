import type { TopicModule } from '@glimr/shared'
import type { RouteLocationRaw } from 'vue-router'

/**
 * Where each setting lives. The topic settings keep what several tools share (general,
 * product, voice, publishing, budget); each tool has its own page, behind the gear of
 * its view, for what only it uses. A setting is in one place only.
 */
export const SETTINGS_SCOPES = {
  topic: ['general', 'product', 'voice', 'publishing', 'budget'],
  curation: ['sources', 'triage', 'newsletter', 'page', 'feed'],
  engagement: ['searches', 'conversations'],
  compose: ['compose'],
} as const

export type SettingsScope = keyof typeof SETTINGS_SCOPES
export type SettingsTab = (typeof SETTINGS_SCOPES)[SettingsScope][number]
export const TOOL_SCOPES = ['curation', 'engagement', 'compose'] as const satisfies readonly (
  SettingsScope | TopicModule
)[]

export const SCOPE_ROUTES: Record<SettingsScope, string> = {
  topic: 'settings',
  curation: 'curation-settings',
  engagement: 'engagement-settings',
  compose: 'compose-settings',
}

export function scopeOfTab(tab: string): SettingsScope | null {
  for (const [scope, tabs] of Object.entries(SETTINGS_SCOPES))
    if ((tabs as readonly string[]).includes(tab)) return scope as SettingsScope
  return null
}

/**
 * The page and tab of a setting, from the names used before the tools had their own
 * settings (`?tab=sources&sub=conversations` was the conversation searches).
 */
export function settingsLocation(
  topicId: string,
  tab?: string,
  query: Record<string, string | undefined> = {},
): RouteLocationRaw {
  let target = tab
  const rest = { ...query }
  if (tab === 'sources' && rest.sub === 'conversations') {
    target = 'searches'
    delete rest.sub
  }
  const scope = target ? (scopeOfTab(target) ?? 'topic') : 'topic'
  return {
    name: SCOPE_ROUTES[scope],
    params: { topicId },
    query: { ...rest, ...(target && scopeOfTab(target) ? { tab: target } : {}) },
  }
}
