<script setup lang="ts">
import { computed } from 'vue'
import { cn } from '@/lib/utils'

type AlertVariant = 'info' | 'success' | 'error'

interface Props {
  variant?: AlertVariant
  class?: string
}

const props = withDefaults(defineProps<Props>(), {
  variant: 'info'
})

const styles: Record<AlertVariant, string> = {
  info: 'border-navy-200 bg-navy-50 text-navy',
  success: 'border-success/30 bg-success/10 text-success',
  error: 'border-danger/30 bg-danger/10 text-danger'
}

const labels: Record<AlertVariant, string> = {
  info: 'Information',
  success: 'Success',
  error: 'Error'
}

const role = computed(() => props.variant === 'error' ? 'alert' : 'status')
const classes = computed(() => cn('rounded-lg border px-4 py-3 text-sm', styles[props.variant], props.class))
</script>

<template>
  <div :role="role" :class="classes">
    <span class="sr-only">{{ labels[variant] }}: </span>
    <slot />
  </div>
</template>
