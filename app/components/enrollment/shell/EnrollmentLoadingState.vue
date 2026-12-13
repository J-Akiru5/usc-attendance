<script setup lang="ts">
interface Props {
  label?: string
  rows?: number
}

const props = withDefaults(defineProps<Props>(), {
  label: 'Loading…',
  rows: 3
})
</script>

<template>
  <div role="status" aria-live="polite" class="space-y-2">
    <span class="sr-only">{{ props.label }}</span>
    <div
      v-for="row in props.rows"
      :key="row"
      class="h-4 animate-pulse rounded bg-navy/10 motion-reduce:animate-none"
      :class="row === props.rows ? 'w-2/3' : 'w-full'"
      aria-hidden="true"
    />
  </div>
</template>
