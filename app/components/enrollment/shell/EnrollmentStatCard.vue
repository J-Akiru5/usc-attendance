<script setup lang="ts">
interface Props {
  label: string
  value?: string | number | null
  hint?: string
  loading?: boolean
}

withDefaults(defineProps<Props>(), {
  value: null,
  hint: '',
  loading: false
})
</script>

<template>
  <div class="rounded-xl border border-line bg-paper-panel p-4 shadow-sm">
    <dt class="text-[10px] font-bold uppercase tracking-wider text-slate">
      {{ label }}
    </dt>
    <dd class="mt-1 min-h-9">
      <span v-if="loading" class="sr-only">Loading {{ label.toLowerCase() }}</span>
      <span v-if="loading" class="mt-2 block h-8 w-20 animate-pulse rounded bg-navy/10 motion-reduce:animate-none" aria-hidden="true" />
      <span v-else class="font-serif text-3xl font-bold text-navy">{{ value ?? '—' }}</span>
      <span v-if="hint" class="mt-1 block text-xs text-slate">{{ hint }}</span>
    </dd>
  </div>
</template>
