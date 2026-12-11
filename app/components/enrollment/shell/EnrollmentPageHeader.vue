<script setup lang="ts">
interface Props {
  title: string
  description?: string
}

withDefaults(defineProps<Props>(), {
  description: ''
})
</script>

<template>
  <header class="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
    <div class="min-w-0">
      <p class="text-[10px] font-bold uppercase tracking-[0.18em] text-gold-dark">
        Enrollment
      </p>
      <h1 class="mt-1 text-2xl font-bold font-serif text-navy sm:text-3xl">
        {{ title }}
      </h1>
      <p v-if="description" class="mt-1 max-w-3xl text-sm text-slate">
        {{ description }}
      </p>
    </div>
    <div v-if="$slots.actions" class="flex flex-wrap gap-2">
      <slot name="actions" />
    </div>
  </header>
</template>
