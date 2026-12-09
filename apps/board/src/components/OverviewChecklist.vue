<script setup lang="ts">
/**
 * Setup checklist of a topic: on its overview (every tool), or at the top of a tool's page
 * (`tool`: that tool's steps). Every line is derived from the real state (keys, sources,
 * accounts, items sorted…), never ticked by hand, so it cannot lie. Once all is done it
 * goes away; before, it can be folded to one line. Folding is the user's choice and is kept:
 * per topic (overview and every tool alike), in the account so it holds on every device.
 */
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import Icon from './Icon.vue'
import { session } from '../lib/session'
import { useSetupChecklist, type ChecklistTool } from '../lib/setup-checklist'
import { supabase } from '../lib/supabase'

const props = defineProps<{ topicId: string; tool?: ChecklistTool }>()
const { t } = useI18n()
const id = useId()
const { lines } = useSetupChecklist(
  () => props.topicId,
  () => props.tool ?? null,
)
const doneCount = computed(() => lines.value.filter((l) => l.done).length)
const allDone = computed(() => lines.value.length > 0 && doneCount.value === lines.value.length)

// Topics whose checklist the user folded, kept in the account (user_metadata), so the
// choice holds on every page of the topic and on every device. The browser keeps a copy
// (and the old per-page keys) for accounts that never saved it.
const ACCOUNT_KEY = 'checklist_folded'
const localKey = () => `glimr.checklist.${props.topicId}`
// null: never set in the account (the browser's copy decides).
const accountFolded = computed(() => {
  const list = session.value?.user.user_metadata?.[ACCOUNT_KEY]
  return Array.isArray(list) ? (list as string[]) : null
})
function readLocal(): boolean {
  try {
    const keys = [localKey(), `${localKey()}.${props.tool ?? ''}`]
    return keys.some((k) => localStorage.getItem(k) === 'folded')
  } catch {
    return false
  }
}
const localFolded = ref(false)
watch(
  () => props.topicId,
  () => (localFolded.value = readLocal()),
  { immediate: true },
)
const folded = computed(() =>
  accountFolded.value ? accountFolded.value.includes(props.topicId) : localFolded.value,
)

function setFolded(value: boolean) {
  localFolded.value = value
  try {
    for (const tool of ['', '.curation', '.engagement', '.compose'])
      localStorage.removeItem(`${localKey()}${tool}`)
    if (value) localStorage.setItem(localKey(), 'folded')
  } catch {
    // storage unavailable: the account still keeps the choice
  }
  if (!session.value) return
  const others = (accountFolded.value ?? []).filter((id) => id !== props.topicId)
  void supabase.auth.updateUser({
    data: { [ACCOUNT_KEY]: value ? [...others, props.topicId] : others },
  })
}
</script>

<template>
  <section v-if="lines.length && !allDone" class="checklist" :aria-labelledby="`${id}-title`">
    <div class="head">
      <h2 :id="`${id}-title`">{{ t('checklist.title') }}</h2>
      <p class="progress">
        {{ t('checklist.progress', { done: doneCount, total: lines.length }) }}
      </p>
      <button
        type="button"
        class="button"
        data-size="small"
        :aria-expanded="!folded"
        :aria-controls="`${id}-list`"
        @click="setFolded(!folded)"
      >
        {{ folded ? t('checklist.show') : t('checklist.hide') }}
      </button>
    </div>
    <ol v-show="!folded" :id="`${id}-list`" class="lines">
      <li v-for="line in lines" :key="line.key" :data-done="line.done || undefined">
        <span class="mark" aria-hidden="true">{{ line.done ? '✓' : '' }}</span>
        <span :id="`${id}-${line.key}`" class="label">
          <span class="visually-hidden">{{
            line.done ? t('checklist.done') : t('checklist.todo')
          }}</span>
          {{ line.label }}
        </span>
        <!-- Several lines share an action word ("Choose the account"): the line's label
             describes which one. -->
        <RouterLink
          v-if="!line.done"
          :to="line.to"
          class="button"
          data-size="small"
          :aria-describedby="`${id}-${line.key}`"
        >
          <Icon :name="line.icon" :size="16" />
          {{ line.action }}
        </RouterLink>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.checklist {
  display: grid;
  gap: var(--space-3);
  margin-bottom: var(--space-6);
  padding: var(--space-4) var(--space-5);
  border: 1px solid var(--color-border-subtle);
  border-inline-start: 6px solid var(--color-accent-fill);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-4);
}

.head h2 {
  margin: 0;
  font-size: 1.25rem;
}

.progress {
  flex: 1;
  margin: 0;
  color: var(--color-text-muted);
}

.lines {
  display: grid;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.lines li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-3);
  min-height: 2.75rem;
}

.mark {
  display: grid;
  flex: none;
  place-items: center;
  width: 1.5rem;
  height: 1.5rem;
  border: 1.5px solid var(--color-border);
  border-radius: 50%;
  font-size: 0.875rem;
  font-weight: 700;
}

[data-done] .mark {
  border-color: var(--color-success);
  background: var(--color-success-soft);
  color: var(--color-success);
}

[data-done] .label {
  color: var(--color-text-muted);
}

.label {
  flex: 1;
}
</style>
