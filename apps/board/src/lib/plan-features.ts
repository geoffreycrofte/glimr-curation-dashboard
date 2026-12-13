import { planFeatures } from '@glimr/shared'
import { useQuery } from '@pinia/colada'
import { computed } from 'vue'
import { api } from './api'
import { useWorkspace } from './workspace'

/**
 * What the current workspace's offer unlocks (newsletter, Conversations, MCP…). Null while
 * the offer loads: nothing is locked until it is known.
 */
export function usePlanFeatures() {
  const { workspaceId } = useWorkspace()
  const { data: plan } = useQuery({
    key: () => ['workspace-plan', workspaceId.value ?? ''],
    query: () => api.workspacePlan(workspaceId.value!),
    enabled: () => !!workspaceId.value,
  })
  return { plan, features: computed(() => (plan.value ? planFeatures(plan.value.plan) : null)) }
}
