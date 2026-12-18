<script setup lang="ts">
/**
 * The app's shortcuts (long press on the installed icon, manifest "shortcuts"): a fixed
 * address that opens a form in the last topic opened, or else the first topic that has the
 * tool. "add-link": the news watch with its "Add a link" form open. "create-from-link": a
 * new post of Création, links mode, its link field focused.
 */
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import Icon from '../components/Icon.vue'
import { api } from '../lib/api'
import { describeError } from '../lib/errors'
import { lastTopic } from '../lib/last-topic'
import { useWorkspace } from '../lib/workspace'

const props = defineProps<{ action: string }>()
const { t } = useI18n()
const router = useRouter()
const { workspaceId } = useWorkspace()
const error = ref('')

const MODULES = { 'add-link': 'curation', 'create-from-link': 'compose' } as const

/** The last topic opened, then those of the current workspace, then the others. */
async function topicWith(module: 'curation' | 'compose'): Promise<string | null> {
  const topics = await api.topics()
  const last = lastTopic()
  const order = [
    ...topics.filter((tp) => tp.id === last),
    ...topics.filter((tp) => tp.id !== last && tp.workspace_id === workspaceId.value),
    ...topics.filter((tp) => tp.id !== last && tp.workspace_id !== workspaceId.value),
  ]
  for (const candidate of order) {
    const topic = await api.topic(candidate.id)
    if (topic.config.modules[module]) return topic.id
  }
  return null
}

onMounted(async () => {
  const module = MODULES[props.action as keyof typeof MODULES]
  if (!module) return void router.replace({ name: 'home' })
  try {
    const topicId = await topicWith(module)
    // No topic with this tool: the home page offers to create one or to turn it on.
    if (!topicId) return void router.replace({ name: 'home' })
    if (props.action === 'add-link') {
      await router.replace({ name: 'board', params: { topicId }, query: { add: 'link' } })
    } else {
      const created = await api.createComposition(topicId, { mode: 'links' })
      await router.replace({
        name: 'composition',
        params: { topicId, compositionId: created.id },
        query: { focus: 'link' },
      })
    }
  } catch (err) {
    error.value = describeError((err as Error).message, t).text
  }
})
</script>

<template>
  <div class="shortcut">
    <h1 tabindex="-1">
      {{ t(`shortcuts.${action === 'add-link' ? 'addLink' : 'createFromLink'}`) }}
    </h1>
    <p v-if="!error" role="status">{{ t('common.loading') }}</p>
    <p v-else class="notice notice-inline" data-tone="danger" role="alert">
      <Icon name="alert-circle" />
      <span>{{ error }}</span>
    </p>
  </div>
</template>
