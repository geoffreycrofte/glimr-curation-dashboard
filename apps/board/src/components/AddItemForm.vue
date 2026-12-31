<script setup lang="ts">
import type { ItemKind } from '@glimr/shared'
import { useMutation, useQueryCache } from '@pinia/colada'
import { ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { describeError } from '../lib/errors'
import { api } from '../lib/api'
import Icon from './Icon.vue'
import KindSelect from './KindSelect.vue'

const props = defineProps<{
  topicId: string
  /** A page of its own (the app's shortcut): the form always shown, no toggle. */
  standalone?: boolean
}>()
const { t } = useI18n()
const queryCache = useQueryCache()
const id = useId()

const open = ref(!!props.standalone)

const url = ref('')
const title = ref('')
const kind = ref<ItemKind | null>(null)
const validate = ref(true)
const message = ref('')
const isError = ref(false)

const { mutate, isLoading } = useMutation({
  mutation: () =>
    api.addItem(props.topicId, {
      url: url.value,
      title: title.value.trim() || undefined,
      kind: kind.value,
      status: validate.value ? 'validated' : 'new',
    }),
  async onSuccess(result) {
    isError.value = false
    const status = t(`statusOne.${result.status}`)
    message.value = result.created
      ? t('addItem.created', { title: result.title ?? result.canonical_url, status })
      : t('addItem.exists', { status })
    if (result.created) {
      url.value = ''
      title.value = ''
      kind.value = null
    }
    await queryCache.invalidateQueries({ key: ['items', props.topicId] })
  },
  onError(err) {
    isError.value = true
    message.value = describeError(err.message, t).text
  },
})
</script>

<template>
  <section
    class="add-item"
    :class="{ standalone }"
    :aria-labelledby="standalone ? undefined : `${id}-heading`"
  >
    <template v-if="!standalone">
      <h2 :id="`${id}-heading`" class="visually-hidden">{{ t('addItem.title') }}</h2>
      <button
        type="button"
        class="button"
        :aria-expanded="open"
        :aria-controls="`${id}-form`"
        @click="open = !open"
      >
        <Icon name="plus" :size="18" />
        {{ t('addItem.toggle') }}
      </button>
    </template>

    <form v-show="open" :id="`${id}-form`" class="form" @submit.prevent="mutate()">
      <div class="form-row">
        <label :for="`${id}-url`">{{ t('addItem.url') }}</label>
        <input
          :id="`${id}-url`"
          v-model="url"
          class="field"
          type="url"
          required
          autocomplete="url"
        />
      </div>
      <div class="form-row">
        <label :for="`${id}-title`"
          >{{ t('addItem.linkTitle') }} ({{ t('common.optional') }})</label
        >
        <input
          :id="`${id}-title`"
          v-model="title"
          class="field"
          type="text"
          maxlength="500"
          :aria-describedby="`${id}-title-hint`"
        />
        <p :id="`${id}-title-hint`" class="hint">{{ t('addItem.linkTitleHint') }}</p>
      </div>
      <div class="form-row">
        <label :for="`${id}-kind`">{{ t('addItem.kind') }}</label>
        <KindSelect :id="`${id}-kind`" :topic-id="topicId" v-model="kind" />
      </div>
      <div class="form-check">
        <input
          :id="`${id}-validate`"
          v-model="validate"
          type="checkbox"
          :aria-describedby="`${id}-validate-hint`"
        />
        <label :for="`${id}-validate`">{{ t('addItem.validate') }}</label>
        <p :id="`${id}-validate-hint`" class="hint">{{ t('addItem.validateHint') }}</p>
      </div>
      <div>
        <button type="submit" class="button" data-variant="primary" :disabled="isLoading">
          {{ isLoading ? t('addItem.submitting') : t('addItem.submit') }}
        </button>
      </div>
    </form>
    <p role="status" :class="{ error: isError }">{{ message }}</p>
  </section>
</template>

<style scoped>
/* In the page's toolbar: the button sits by the search, the open form takes a full row. */
.add-item {
  display: contents;
}

/* Its message under the tools, on a row of its own; out of the flow while empty (still
   in the page, so that it is announced when it fills). */
.add-item:not(.standalone) > [role='status'] {
  flex-basis: 100%;
  margin: 0;
}

.add-item > [role='status']:empty {
  position: absolute;
}

/* A page of its own: the form is the page's content. */
.add-item.standalone {
  display: block;
}

.form {
  flex-basis: 100%;
  max-width: 40rem;
  padding: var(--space-5) var(--space-6) var(--space-6);
  border: 1px solid var(--color-border-subtle);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  box-shadow: var(--shadow-card);
}
</style>
