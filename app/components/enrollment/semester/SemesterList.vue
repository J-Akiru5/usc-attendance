<script setup lang="ts">
import Badge from '@/components/ui/Badge.vue'
import Button from '@/components/ui/Button.vue'
import EnrollmentLoadingState from '../shell/EnrollmentLoadingState.vue'
import {
  enrollmentWindowState,
  formatDate,
  formatDateRange,
  formatDateTime,
  semesterStatusLabel,
  semesterStatusVariant,
  termLabel,
  type Semester
} from '../shell/enrollment-ui'

interface Props {
  semesters: Semester[]
  loading: boolean
  canManage: boolean
  busyId?: string
}

const props = withDefaults(defineProps<Props>(), {
  busyId: ''
})

const emit = defineEmits<{
  edit: [semester: Semester]
  activate: [semester: Semester]
}>()

function windowLabel(semester: Semester): string {
  if (!semester.enrollmentOpensAt && !semester.enrollmentClosesAt) return 'Not set'
  return `${formatDateTime(semester.enrollmentOpensAt)} – ${formatDateTime(semester.enrollmentClosesAt)}`
}

function windowBadge(semester: Semester): { label: string, variant: 'default' | 'success' | 'warning' } {
  const state = enrollmentWindowState(semester)
  if (state.state === 'open') return { label: 'Open now', variant: 'success' }
  if (state.state === 'upcoming') return { label: 'Upcoming', variant: 'warning' }
  if (state.state === 'closed') return { label: 'Closed', variant: 'default' }
  return { label: 'Not set', variant: 'default' }
}
</script>

<template>
  <div :aria-busy="props.loading">
    <div v-if="props.loading && props.semesters.length === 0" class="rounded-xl border border-line bg-paper-panel p-5">
      <EnrollmentLoadingState label="Loading semesters" :rows="4" />
    </div>

    <template v-else-if="props.semesters.length > 0">
      <p v-if="props.loading" role="status" class="mb-2 text-xs text-slate">
        Refreshing semesters…
      </p>

      <div class="hidden overflow-x-auto rounded-xl border border-line bg-paper-panel md:block">
        <table class="w-full text-sm">
          <caption class="sr-only">
            Semester configuration, current term first
          </caption>
          <thead class="bg-paper">
            <tr>
              <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                Term
              </th>
              <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                Dates
              </th>
              <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                Enrollment window
              </th>
              <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                Add/drop
              </th>
              <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                Units
              </th>
              <th scope="col" class="px-3 py-2 text-right text-[10px] font-bold uppercase tracking-wider text-slate">
                <span class="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="semester in props.semesters"
              :key="semester.id"
              class="border-t border-line align-top"
            >
              <th scope="row" class="max-w-64 px-3 py-3 text-left font-normal">
                <span class="block font-semibold text-navy">{{ semester.name }}</span>
                <span class="mt-1 flex flex-wrap gap-1">
                  <Badge v-if="semester.isCurrent" variant="success">Current</Badge>
                  <Badge :variant="semesterStatusVariant(semester.status)">
                    {{ semesterStatusLabel(semester.status) }}
                  </Badge>
                </span>
                <span class="mt-1 block text-xs text-slate">
                  {{ semester.academicYear || 'Academic year not set' }} ·
                  {{ termLabel(semester.term) }} ·
                  {{ semester._count?.enrollments ?? 0 }} enrollments
                </span>
              </th>
              <td class="whitespace-nowrap px-3 py-3 text-slate">
                {{ formatDateRange(semester.startsOn, semester.endsOn) }}
              </td>
              <td class="px-3 py-3 text-slate">
                <span class="block text-xs">{{ windowLabel(semester) }}</span>
                <Badge :variant="windowBadge(semester).variant" class="mt-1">
                  {{ windowBadge(semester).label }}
                </Badge>
              </td>
              <td class="whitespace-nowrap px-3 py-3 text-slate">
                {{ semester.addDropDeadline ? formatDate(semester.addDropDeadline) : 'Not set' }}
              </td>
              <td class="whitespace-nowrap px-3 py-3 text-slate">
                {{ semester.maxUnits }}
              </td>
              <td class="px-3 py-3">
                <div v-if="props.canManage" class="flex justify-end gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    :aria-label="`Edit ${semester.name}`"
                    @click="emit('edit', semester)"
                  >
                    Edit
                  </Button>
                  <Button
                    v-if="!semester.isCurrent"
                    variant="gold"
                    size="sm"
                    :disabled="props.busyId === semester.id"
                    :aria-busy="props.busyId === semester.id"
                    :aria-label="`Make ${semester.name} the current term`"
                    @click="emit('activate', semester)"
                  >
                    {{ props.busyId === semester.id ? 'Activating…' : 'Set current' }}
                  </Button>
                </div>
                <p v-else class="text-right text-xs text-slate">
                  Read only
                </p>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <ul class="space-y-3 md:hidden">
        <li
          v-for="semester in props.semesters"
          :key="semester.id"
          class="rounded-xl border border-line bg-paper-panel p-4 shadow-sm"
        >
          <div class="flex flex-wrap items-start justify-between gap-2">
            <h3 class="text-sm font-semibold text-navy">
              {{ semester.name }}
            </h3>
            <span class="flex flex-wrap gap-1">
              <Badge v-if="semester.isCurrent" variant="success">Current</Badge>
              <Badge :variant="semesterStatusVariant(semester.status)">
                {{ semesterStatusLabel(semester.status) }}
              </Badge>
            </span>
          </div>
          <p class="mt-1 text-xs text-slate">
            {{ semester.academicYear || 'Academic year not set' }} · {{ termLabel(semester.term) }}
          </p>

          <dl class="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
            <div>
              <dt class="font-semibold text-navy">
                Dates
              </dt>
              <dd class="text-slate">
                {{ formatDateRange(semester.startsOn, semester.endsOn) }}
              </dd>
            </div>
            <div>
              <dt class="font-semibold text-navy">
                Add/drop
              </dt>
              <dd class="text-slate">
                {{ semester.addDropDeadline ? formatDate(semester.addDropDeadline) : 'Not set' }}
              </dd>
            </div>
            <div>
              <dt class="font-semibold text-navy">
                Enrollment window
              </dt>
              <dd class="text-slate">
                {{ windowLabel(semester) }}
              </dd>
            </div>
            <div>
              <dt class="font-semibold text-navy">
                Max units
              </dt>
              <dd class="text-slate">
                {{ semester.maxUnits }}
              </dd>
            </div>
          </dl>

          <div v-if="props.canManage" class="mt-3 flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              :aria-label="`Edit ${semester.name}`"
              @click="emit('edit', semester)"
            >
              Edit
            </Button>
            <Button
              v-if="!semester.isCurrent"
              variant="gold"
              size="sm"
              :disabled="props.busyId === semester.id"
              :aria-busy="props.busyId === semester.id"
              :aria-label="`Make ${semester.name} the current term`"
              @click="emit('activate', semester)"
            >
              {{ props.busyId === semester.id ? 'Activating…' : 'Set current' }}
            </Button>
          </div>
        </li>
      </ul>
    </template>
  </div>
</template>
