import { newsletterReady } from '@glimr/shared'
import { useQuery } from '@pinia/colada'
import { computed, type MaybeRefOrGetter, toValue } from 'vue'
import { useI18n } from 'vue-i18n'
import type { RouteLocationRaw } from 'vue-router'
import type { IconName } from '../components/Icon.vue'
import { api } from './api'
import { settingsLocation } from './settings-scope'
import { useTopicSummary } from './topic-summary'
import { usePlanFeatures } from './plan-features'
import { useWorkspace } from './workspace'

export type ChecklistTool = 'curation' | 'engagement' | 'compose'

export interface ChecklistLine {
  key: string
  label: string
  done: boolean
  to: RouteLocationRaw
  action: string
  icon: IconName
}

/** Items to sort (validate, reject…) for the step `sort` of the checklist to be done. */
const FIRST_SORT = 2

/**
 * Setup steps of a topic, derived from its real state (keys, sources, runs, items sorted…),
 * never ticked by hand, so they cannot lie. `tool`: the steps of that tool, shown on its
 * page; none: the overview's list, a few steps per tool that is on.
 */
export function useSetupChecklist(
  topicId: MaybeRefOrGetter<string>,
  tool: MaybeRefOrGetter<ChecklistTool | null> = null,
) {
  const { t } = useI18n()
  const { workspaceId } = useWorkspace()
  const { topic, modules } = useTopicSummary(() => toValue(topicId))
  const { features } = usePlanFeatures()
  const on = (m: ChecklistTool) => {
    const only = toValue(tool)
    // Conversations outside the offer: no steps for it.
    if (m === 'engagement' && features.value?.conversations === false) return false
    return !!modules.value?.[m] && (only === null || only === m)
  }

  const { data: credentials } = useQuery({
    key: () => ['credentials', workspaceId.value ?? ''],
    query: () => api.credentials(workspaceId.value!),
    enabled: () => !!workspaceId.value,
  })
  const { data: sources } = useQuery({
    key: () => ['sources', toValue(topicId), 'curation'],
    query: () => api.sources(toValue(topicId), 'curation'),
    enabled: () => on('curation'),
  })
  const { data: searches } = useQuery({
    key: () => ['sources', toValue(topicId), 'engagement'],
    query: () => api.sources(toValue(topicId), 'engagement'),
    enabled: () => on('engagement'),
  })
  const { data: curationCounts } = useQuery({
    key: () => ['items', toValue(topicId), 'counts'],
    query: () => api.counts(toValue(topicId)),
    enabled: () => on('curation'),
  })
  const { data: engagementCounts } = useQuery({
    key: () => ['conversations', toValue(topicId), 'counts'],
    query: () => api.counts(toValue(topicId), 'engagement'),
    enabled: () => on('engagement'),
  })
  const { data: compositions } = useQuery({
    key: () => ['compositions', toValue(topicId)],
    query: () => api.compositions(toValue(topicId)),
    enabled: () => on('compose'),
  })
  const { data: queue } = useQuery({
    key: () => ['queue', toValue(topicId)],
    query: () => api.queue(toValue(topicId)),
    enabled: () => on('curation'),
  })

  const settings = (tab: string) => settingsLocation(toValue(topicId), tab)
  const view = (name: string, query?: Record<string, string>): RouteLocationRaw => ({
    name,
    params: { topicId: toValue(topicId) },
    ...(query ? { query } : {}),
  })

  const lines = computed<ChecklistLine[]>(() => {
    const config = topic.value?.config
    if (!config) return []
    const only = toValue(tool)
    const sorted = (['validated', 'rejected', 'published', 'archived'] as const).reduce(
      (sum, s) => sum + (curationCounts.value?.[s] ?? 0),
      0,
    )
    const list: ChecklistLine[] = [
      {
        key: 'ai',
        label: t('checklist.ai'),
        done: !!credentials.value?.some(
          (c) => c.provider === 'anthropic' && c.status !== 'invalid',
        ),
        to: '/connections',
        action: t('checklist.connect'),
        icon: 'sparkles',
      },
    ]
    const productLine: ChecklistLine = {
      key: 'product',
      label: t('checklist.product'),
      done: !!config.product.description.trim(),
      to: settings('product'),
      action: t('checklist.describe'),
      icon: 'pencil',
    }

    if (on('curation')) {
      list.push({
        key: 'sources',
        label: t('checklist.sources'),
        done: !!sources.value?.length,
        to: settings('sources'),
        action: t('checklist.addSources'),
        icon: 'rss',
      })
      if (only === 'curation')
        list.push(
          {
            key: 'criteria',
            label: t('checklist.criteria'),
            done: !!config.ai.relevance_criteria.trim(),
            to: settings('triage'),
            action: t('checklist.write'),
            icon: 'list-check',
          },
          {
            key: 'first-run',
            label: t('checklist.firstCollect'),
            done: !!sources.value?.some((s) => s.last_run_at),
            to: view('board'),
            action: t('checklist.openWatch'),
            icon: 'refresh',
          },
        )
      // A line per network aimed at during onboarding, done once an account publishes it.
      for (const channel of config.target_channels)
        list.push({
          key: `network-${channel}`,
          label: t('checklist.network', { network: t(`draft.channels.${channel}`) }),
          done: config.channels.some((c) => c.channel === channel),
          to: settings('publishing'),
          action: t('checklist.choose'),
          icon: channel,
        })
      if (config.target_newsletter && features.value?.newsletter !== false)
        list.push({
          key: 'newsletter',
          label: t('checklist.newsletter'),
          done: newsletterReady(config),
          to: settings('newsletter'),
          action: t('checklist.setUp'),
          icon: 'mail',
        })
      list.push(
        {
          key: 'sort',
          label: t('checklist.sort', { count: FIRST_SORT }),
          done: sorted >= FIRST_SORT,
          to: view('board'),
          action: t('checklist.openWatch'),
          icon: 'list-check',
        },
        {
          key: 'schedule',
          label: t('checklist.schedule'),
          done: !!queue.value?.length,
          to: view('board', { status: 'validated' }),
          action: t('checklist.openValidated'),
          icon: 'calendar',
        },
      )
    }

    if (on('compose')) {
      if (only === 'compose') {
        list.push(productLine, {
          key: 'compose-network',
          label: t('checklist.anyNetwork'),
          done: config.channels.length > 0,
          to: settings('publishing'),
          action: t('checklist.choose'),
          icon: 'send',
        })
      }
      list.push({
        key: 'compose',
        label: t('checklist.compose'),
        done: !!compositions.value?.length,
        to: view('compose'),
        action: t('checklist.openCompose'),
        icon: 'writing',
      })
    }

    if (on('engagement')) {
      if (only === 'engagement')
        list.push(
          productLine,
          {
            key: 'engagement-criteria',
            label: t('checklist.engagementCriteria'),
            done: !!config.engagement.criteria.trim(),
            to: settings('conversations'),
            action: t('checklist.write'),
            icon: 'list-check',
          },
          {
            key: 'searches',
            label: t('checklist.searches'),
            done: !!searches.value?.length,
            to: settings('searches'),
            action: t('checklist.addSearches'),
            icon: 'search',
          },
          {
            key: 'first-search',
            label: t('checklist.firstSearch'),
            done: !!searches.value?.some((s) => s.last_run_at),
            to: view('engagement'),
            action: t('checklist.openConversations'),
            icon: 'refresh',
          },
        )
      list.push({
        key: 'conversations',
        label: t('checklist.conversations'),
        done:
          (engagementCounts.value?.validated ?? 0) + (engagementCounts.value?.rejected ?? 0) > 0,
        to: view('engagement'),
        action: t('checklist.openConversations'),
        icon: 'messages',
      })
    }
    return list
  })

  return { lines }
}
