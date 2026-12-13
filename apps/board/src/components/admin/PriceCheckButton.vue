<script setup lang="ts">
/**
 * Under a Stripe price field: opens the Checkout page a customer would get with this price,
 * to check it before selling it. Tries the field as typed, saved or not.
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { goToPriceCheck } from '../../lib/billing'
import { describeError } from '../../lib/errors'
import { toast } from '../../lib/toast'
import Icon from '../Icon.vue'

const props = defineProps<{ price: string; describedby?: string }>()
const { t } = useI18n()
const route = useRoute()

const valid = computed(() => /^price_[A-Za-z0-9]+$/.test(props.price.trim()))
const busy = ref(false)
async function open() {
  busy.value = true
  const error = await goToPriceCheck(props.price.trim(), route.fullPath)
  // On success the browser is leaving for Stripe: stay busy until it does.
  if (error) {
    busy.value = false
    toast(describeError(error, t).text)
  }
}
</script>

<template>
  <button
    type="button"
    class="button price-check"
    data-variant="ghost"
    data-size="small"
    :disabled="!valid || busy"
    :aria-busy="busy"
    :aria-describedby="describedby"
    @click="open"
  >
    <Icon name="external-link" />
    {{ busy ? t('admin.priceCheck.opening') : t('admin.priceCheck.open') }}
  </button>
</template>

<style scoped>
.price-check {
  justify-self: start;
}
</style>
