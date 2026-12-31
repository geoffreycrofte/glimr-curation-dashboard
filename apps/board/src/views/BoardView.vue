<script setup lang="ts">
import { ITEM_TOPIC_STATUSES, type ItemTopicStatus } from '@glimr/shared'
import { TabsContent, TabsList, TabsRoot, TabsTrigger } from 'reka-ui'
import { computed, ref } from 'vue'
import { useQuery } from '@pinia/colada'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import AddItemForm from '../components/AddItemForm.vue'
import ItemSearch from '../components/ItemSearch.vue'
import ItemList from '../components/ItemList.vue'
import ScheduledPanel from '../components/ScheduledPanel.vue'
import { api } from '../lib/api'
import { useTopicName } from '../lib/topic-name'
import { useWorkspace } from '../lib/workspace'
import BacklogNotice from '../components/BacklogNotice.vue'
import CollectNow from '../components/CollectNow.vue'
import OverviewChecklist from '../components/OverviewChecklist.vue'
import ToolSettingsLink from '../components/ToolSettingsLink.vue'
import KeyLink from '../components/KeyLink.vue'

const props = defineProps<{ topicId: string }>()
const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const topicName = useTopicName(() => props.topicId)

const { workspaceId } = useWorkspace()
const { data: credentials } = useQuery({
  key: () => ['credentials', workspaceId.value ?? ''],
  query: () => api.credentials(workspaceId.value!),
  enabled: () => !!workspaceId.value,
})
const anthropicMissing = computed(
  () =>
    !!credentials.value &&
    !credentials.value.some((c) => c.provider === 'anthropic' && c.status !== 'invalid'),
)

// "Scheduled" is not a status: validated items waiting for their slot, right after
// "Validated", with direct control on them (the calendar shows them too, with Création).
type Tab = ItemTopicStatus | 'scheduled'
const TABS: readonly Tab[] = ITEM_TOPIC_STATUSES.flatMap((s): Tab[] =>
  s === 'validated' ? [s, 'scheduled'] : [s],
)
const status = computed<Tab>({
  get: () => {
    const q = route.query.status
    return typeof q === 'string' && (TABS as readonly string[]).includes(q) ? (q as Tab) : 'new'
  },
  // The views of the scheduled tab (list, week) do not follow to another tab.
  set: (value) =>
    void router.replace({
      query: { ...route.query, status: value, view: undefined, week: undefined },
    }),
})

// Under the 'items' key: every status change or new item refreshes the counters too.
const { data: counts } = useQuery({
  key: () => ['items', props.topicId, 'counts'],
  query: () => api.counts(props.topicId),
})

const announcement = ref('')

// Same query as the settings page: shared cache.
const { data: topic } = useQuery({
  key: () => ['topic', props.topicId],
  query: () => api.topic(props.topicId),
})
const curationOff = computed(() => topic.value?.config.modules.curation === false)
</script>

<template>
  <!-- The heading and the gear of the tool's settings, as on every tool page. -->
  <div class="page-head">
    <div class="title-row">
      <h1 tabindex="-1">{{ t('board.heading', { topic: topicName }) }}</h1>
      <ToolSettingsLink :topic-id="topicId" tool="curation" />
    </div>
  </div>
  <!-- The tools of the list, on one row under the heading: search (a field, taking the room
       left) then add a link; the form opens on a row of its own. -->
  <div v-if="!curationOff" class="board-tools">
    <ItemSearch :topic-id="topicId" />
    <AddItemForm :topic-id="topicId" />
  </div>
  <p v-if="curationOff" class="notice" role="note">
    {{ t('modules.curationOff') }}
    <RouterLink :to="{ name: 'settings', params: { topicId } }">
      {{ t('modules.turnOn') }}
    </RouterLink>
  </p>
  <template v-else>
    <p v-if="anthropicMissing" class="notice" role="note">
      {{ t('board.noAnthropicKey') }}
      <KeyLink provider="anthropic" />
    </p>
    <BacklogNotice
      v-if="topic"
      :topic-id="topicId"
      :config="topic.config"
      module="curation"
      :to-sort="counts?.new"
    />

    <OverviewChecklist :topic-id="topicId" tool="curation" />
    <TabsRoot v-model="status" activation-mode="manual">
      <TabsList :aria-label="t('board.statusFilter')" v-scroll-active class="filter-row tab-row">
        <TabsTrigger v-for="s in TABS" :key="s" :value="s" class="chip">
          {{ s === 'scheduled' ? t('scheduled.tab') : t(`status.${s}`) }}
          <span v-if="counts?.[s] !== undefined" class="chip-count">
            <span class="visually-hidden">(</span>{{ counts[s]
            }}<span class="visually-hidden">)</span>
          </span>
        </TabsTrigger>
      </TabsList>
      <TabsContent v-for="s in ITEM_TOPIC_STATUSES" :key="s" :value="s" class="panel">
        <ItemList :topic-id="topicId" :status="s" @announce="announcement = $event" />
      </TabsContent>
      <TabsContent value="scheduled" class="panel">
        <ScheduledPanel :topic-id="topicId" items-only />
      </TabsContent>
    </TabsRoot>
    <!-- Last collection, at the foot: reading for when the lists are empty, out of the way
         on a phone the rest of the time. -->
    <CollectNow
      class="collect-foot"
      :topic-id="topicId"
      module="curation"
      @announce="announcement = $event"
    />
  </template>

  <div role="status" class="visually-hidden">{{ announcement }}</div>
</template>

<style scoped>
.board-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
  margin-bottom: var(--space-5);
}

.collect-foot {
  margin: var(--space-8) 0 0;
}
</style>
