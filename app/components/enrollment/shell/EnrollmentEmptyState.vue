<script setup lang="ts">
import { computed } from 'vue'
import { cn } from '@/lib/utils'

interface Props {
  title: string
  description?: string
  headingLevel?: 2 | 3 | 4
  class?: string
}

const props = withDefaults(defineProps<Props>(), {
  description: '',
  headingLevel: 3
})

const headingTag = computed(() => `h${props.headingLevel}`)
</script>

<template>
  <div :class="cn('rounded-xl border border-dashed border-line bg-paper px-5 py-8 text-center', props.class)">
    <div class="mx-auto mb-3 h-1 w-10 rounded-full bg-gold" aria-hidden="true" />
    <component :is="headingTag" class="text-base font-semibold text-navy">
      {{ title }}
    </component>
    <p v-if="description" class="mx-auto mt-1 max-w-xl text-sm text-slate">
      {{ description }}
    </p>
    <div v-if="$slots.action" class="mt-4 flex flex-wrap justify-center gap-2">
      <slot name="action" />
    </div>
  </div>
</template>
