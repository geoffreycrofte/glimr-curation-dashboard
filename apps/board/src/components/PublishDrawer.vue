<script setup lang="ts">
/**
 * Asks to confirm "schedule on the next slot" or "publish now": a sheet at the bottom of
 * small screens, a dialog on wider ones. Says when the posts will go out when it is known.
 */
import {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogRoot,
  AlertDialogTitle,
} from 'reka-ui'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import Icon from './Icon.vue'

export type PublishWhen = 'next_slot' | 'now'

const props = defineProps<{
  open: boolean
  action: PublishWhen | null
  /** Only failed posts to queue again. */
  retry?: boolean
  /** When the posts would go out ("demain à 16:00"); null: unknown, a general text. */
  slotLabel?: string | null
}>()
const emit = defineEmits<{ 'update:open': [value: boolean]; confirm: [when: PublishWhen] }>()
const { t } = useI18n()

const title = computed(() =>
  props.action === 'now'
    ? t('diffusion.confirmNowTitle')
    : props.retry
      ? t('diffusion.confirmRetryTitle')
      : t('diffusion.confirmScheduleTitle'),
)
const text = computed(() =>
  props.action === 'now'
    ? t('diffusion.confirmNowText')
    : props.slotLabel
      ? t('diffusion.confirmScheduleAt', { when: props.slotLabel })
      : t('diffusion.confirmScheduleText'),
)
const confirmLabel = computed(() =>
  props.action === 'now' ? t('diffusion.publishNow') : t('diffusion.confirmSchedule'),
)
function confirm() {
  if (props.action) emit('confirm', props.action)
}
</script>

<template>
  <AlertDialogRoot :open="open" @update:open="(value) => emit('update:open', value)">
    <AlertDialogPortal>
      <AlertDialogOverlay class="dialog-overlay" />
      <AlertDialogContent class="drawer">
        <AlertDialogTitle class="dialog-title">{{ title }}</AlertDialogTitle>
        <AlertDialogDescription>{{ text }}</AlertDialogDescription>
        <div class="drawer-actions">
          <AlertDialogAction class="button" data-variant="primary" @click="confirm">
            <Icon :name="action === 'now' ? 'send' : 'calendar'" :size="18" />
            {{ confirmLabel }}
          </AlertDialogAction>
          <AlertDialogCancel class="button">{{ t('common.cancel') }}</AlertDialogCancel>
        </div>
      </AlertDialogContent>
    </AlertDialogPortal>
  </AlertDialogRoot>
</template>

<style>
/* Teleported out of the component: not scoped. A sheet at the bottom of the screen. */
.drawer {
  position: fixed;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 50;
  display: grid;
  gap: var(--space-3);
  max-height: 85vh;
  overflow-y: auto;
  padding: var(--space-6) var(--space-5) calc(var(--space-5) + env(safe-area-inset-bottom, 0px));
  border-radius: var(--radius-lg) var(--radius-lg) 0 0;
  background: var(--color-surface);
  color: var(--color-text);
  box-shadow: 0 -10px 40px rgb(0 0 0 / 0.25);
  view-transition-name: quick-publish;
}

.drawer .dialog-title,
.drawer p {
  margin: 0;
}

/* Full-width buttons, the confirmation first, within thumb's reach. */
.drawer-actions {
  display: grid;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.drawer-actions .button {
  justify-content: center;
}

/* Wider screens (opened from a card): a dialog in the middle, buttons side by side. */
@media (min-width: 40.01rem) {
  .drawer {
    top: 50%;
    right: auto;
    bottom: auto;
    left: 50%;
    width: min(28rem, calc(100vw - 2 * var(--space-5)));
    padding: var(--space-6);
    border-radius: var(--radius-lg);
    transform: translate(-50%, -50%);
  }

  .drawer-actions {
    display: flex;
    flex-direction: row-reverse;
    justify-content: flex-start;
  }
}

::view-transition-group(quick-publish) {
  animation-duration: 0.3s;
  animation-timing-function: cubic-bezier(0.2, 0.7, 0.2, 1);
}
</style>
