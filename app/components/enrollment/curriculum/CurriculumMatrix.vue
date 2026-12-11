<script setup lang="ts">
import Badge from '@/components/ui/Badge.vue'
import Button from '@/components/ui/Button.vue'
import EnrollmentAlert from '../shell/EnrollmentAlert.vue'
import EnrollmentLoadingState from '../shell/EnrollmentLoadingState.vue'
import {
  termLabel,
  type CurriculumColumn,
  type CurriculumEntry,
  type EnrollmentTerm
} from '../shell/enrollment-ui'

interface Props {
  columns: CurriculumColumn[]
  canManage: boolean
  busyId?: string
}

const props = withDefaults(defineProps<Props>(), {
  busyId: ''
})

const emit = defineEmits<{
  add: [term: EnrollmentTerm]
  remove: [entry: CurriculumEntry]
  retry: [term: EnrollmentTerm]
}>()

const uid = useId()

function headingId(term: EnrollmentTerm): string {
  return `curriculum-${uid}-${term}`
}

function totalUnits(entries: CurriculumEntry[]): number {
  return entries.reduce((total, entry) => total + (entry.course?.units ?? 0), 0)
}
</script>

<template>
  <div class="grid gap-4 lg:grid-cols-3">
    <section
      v-for="column in props.columns"
      :key="column.term"
      :aria-labelledby="headingId(column.term)"
      :aria-busy="column.loading"
      class="rounded-xl border border-line bg-paper-panel p-4 shadow-sm"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 :id="headingId(column.term)" class="text-sm font-semibold text-navy">
          {{ termLabel(column.term) }}
        </h3>
        <Badge variant="default">
          {{ column.entries.length }} {{ column.entries.length === 1 ? 'course' : 'courses' }}
        </Badge>
      </div>

      <div v-if="column.loading" class="mt-3">
        <EnrollmentLoadingState :label="`Loading ${termLabel(column.term)}`" :rows="3" />
      </div>

      <EnrollmentAlert v-else-if="column.error" variant="error" class="mt-3">
        <div class="space-y-2">
          <p>{{ column.error }}</p>
          <Button variant="outline" size="sm" @click="emit('retry', column.term)">
            Try again
          </Button>
        </div>
      </EnrollmentAlert>

      <ul v-else-if="column.entries.length > 0" class="mt-2 divide-y divide-line">
        <li
          v-for="entry in column.entries"
          :key="entry.id"
          class="flex flex-wrap items-start justify-between gap-2 py-2.5"
        >
          <div class="min-w-0">
            <p class="font-mono text-xs text-slate">
              {{ entry.course?.code ?? 'Course' }}
            </p>
            <p class="text-sm font-medium text-navy">
              {{ entry.course?.title ?? 'Unknown course' }}
            </p>
            <p class="text-xs text-slate">
              {{ entry.course?.units ?? 0 }} units · {{ entry.required ? 'Required' : 'Elective' }}
            </p>
          </div>
          <Button
            v-if="props.canManage"
            variant="ghost"
            size="sm"
            :disabled="props.busyId === entry.id"
            :aria-busy="props.busyId === entry.id"
            :aria-label="`Remove ${entry.course?.code ?? 'course'} from ${termLabel(column.term)}`"
            @click="emit('remove', entry)"
          >
            {{ props.busyId === entry.id ? 'Removing…' : 'Remove' }}
          </Button>
        </li>
      </ul>

      <p v-else class="mt-3 text-sm text-slate">
        No courses in this term yet.
      </p>

      <div class="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
        <p class="text-xs text-slate">
          {{ totalUnits(column.entries) }} units total
        </p>
        <Button
          v-if="props.canManage"
          variant="outline"
          size="sm"
          :aria-label="`Add a course to ${termLabel(column.term)}`"
          @click="emit('add', column.term)"
        >
          Add course
        </Button>
      </div>
    </section>
  </div>
</template>
