<script setup lang="ts">
/**
 * Setup checklist of a topic: on its overview (every tool), or at the top of a tool's page
 * (`tool`: that tool's steps). Every line is derived from the real state (keys, sources,
 * accounts, items sorted…), never ticked by hand, so it cannot lie. Once all is done it
 * goes away; before, it can be folded (per topic and page, in this browser) to one line.
 */
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import Icon from './Icon.vue'
import { useSetupChecklist, type ChecklistTool } from '../lib/setup-checklist'

const props = defineProps<{ topicId: string; tool?: ChecklistTool }>()
const { t } = useI18n()
const id = useId()
const { lines } = useSetupChecklist(
  () => props.topicId,
  () => props.tool ?? null,
)
const doneCount = computed(() => lines.value.filter((l) => l.done).length)
const allDone = computed(() => lines.value.length > 0 && doneCount.value === lines.value.length)

// Folded or not, per topic, in this browser only (a convenience, not a setting).
const storageKey = () => `glimr.checklist.${props.topicId}${props.tool ? `.${props.tool}` : ''}`
const folded = ref(false)
watch(
  () => props.topicId,
  () => {
    try {
      folded.value = localStorage.getItem(storageKey()) === 'folded'
    } catch {
      folded.value = false
    }
  },
  { immediate: true },
)
function setFolded(value: boolean) {
  folded.value = value
  try {
    if (value) localStorage.setItem(storageKey(), 'folded')
    else localStorage.removeItem(storageKey())
  } catch {
    // storage unavailable: folded until the page is left
  }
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
