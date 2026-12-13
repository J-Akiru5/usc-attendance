<script setup lang="ts">
import Badge from '@/components/ui/Badge.vue'
import Button from '@/components/ui/Button.vue'
import EnrollmentLoadingState from '../shell/EnrollmentLoadingState.vue'
import type { Course } from '../shell/enrollment-ui'

interface Props {
  courses: Course[]
  loading: boolean
  canManage: boolean
  busyId?: string
}

const props = withDefaults(defineProps<Props>(), {
  busyId: ''
})

const emit = defineEmits<{
  edit: [course: Course]
  archive: [course: Course]
  restore: [course: Course]
}>()

function prerequisiteCount(course: Course): number | null {
  return course._count?.prerequisites ?? course.prerequisites?.length ?? null
}
</script>

<template>
  <div :aria-busy="props.loading">
    <div v-if="props.loading && props.courses.length === 0" class="rounded-xl border border-line bg-paper-panel p-5">
      <EnrollmentLoadingState label="Loading the course catalog" :rows="5" />
    </div>

    <template v-else-if="props.courses.length > 0">
      <p v-if="props.loading" role="status" class="mb-2 text-xs text-slate">
        Refreshing courses…
      </p>

      <div class="hidden overflow-x-auto rounded-xl border border-line bg-paper-panel md:block">
        <table class="w-full text-sm">
          <caption class="sr-only">
            Course catalog
          </caption>
          <thead class="bg-paper">
            <tr>
              <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                Code
              </th>
              <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                Title
              </th>
              <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                Units
              </th>
              <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                College
              </th>
              <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                Prerequisites
              </th>
              <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                Status
              </th>
              <th scope="col" class="px-3 py-2 text-right text-[10px] font-bold uppercase tracking-wider text-slate">
                <span class="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="course in props.courses"
              :key="course.id"
              class="border-t border-line align-top"
            >
              <th scope="row" class="whitespace-nowrap px-3 py-3 text-left font-mono text-xs font-semibold text-navy">
                {{ course.code }}
              </th>
              <td class="max-w-sm px-3 py-3">
                <span class="block font-medium text-navy">{{ course.title }}</span>
                <span v-if="course.description" class="mt-0.5 line-clamp-2 block text-xs text-slate">
                  {{ course.description }}
                </span>
              </td>
              <td class="whitespace-nowrap px-3 py-3 text-slate">
                {{ course.units }}
              </td>
              <td class="px-3 py-3 text-slate">
                {{ course.college?.code ?? 'General education' }}
              </td>
              <td class="px-3 py-3 text-slate">
                {{ prerequisiteCount(course) ?? '—' }}
              </td>
              <td class="px-3 py-3">
                <Badge :variant="course.archived ? 'warning' : 'success'">
                  {{ course.archived ? 'Archived' : 'Active' }}
                </Badge>
              </td>
              <td class="px-3 py-3">
                <div v-if="props.canManage" class="flex justify-end gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    :aria-label="`Edit ${course.code}`"
                    @click="emit('edit', course)"
                  >
                    Edit
                  </Button>
                  <Button
                    v-if="!course.archived"
                    variant="ghost"
                    size="sm"
                    :disabled="props.busyId === course.id"
                    :aria-label="`Archive ${course.code}`"
                    @click="emit('archive', course)"
                  >
                    Archive
                  </Button>
                  <Button
                    v-else
                    variant="ghost"
                    size="sm"
                    :disabled="props.busyId === course.id"
                    :aria-busy="props.busyId === course.id"
                    :aria-label="`Restore ${course.code}`"
                    @click="emit('restore', course)"
                  >
                    {{ props.busyId === course.id ? 'Restoring…' : 'Restore' }}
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
          v-for="course in props.courses"
          :key="course.id"
          class="rounded-xl border border-line bg-paper-panel p-4 shadow-sm"
        >
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div class="min-w-0">
              <h3 class="font-mono text-xs font-semibold text-slate">
                {{ course.code }}
              </h3>
              <p class="text-sm font-semibold text-navy">
                {{ course.title }}
              </p>
            </div>
            <Badge :variant="course.archived ? 'warning' : 'success'">
              {{ course.archived ? 'Archived' : 'Active' }}
            </Badge>
          </div>

          <dl class="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
            <div>
              <dt class="font-semibold text-navy">
                Units
              </dt>
              <dd class="text-slate">
                {{ course.units }}
              </dd>
            </div>
            <div>
              <dt class="font-semibold text-navy">
                College
              </dt>
              <dd class="text-slate">
                {{ course.college?.code ?? 'General education' }}
              </dd>
            </div>
            <div>
              <dt class="font-semibold text-navy">
                Prerequisites
              </dt>
              <dd class="text-slate">
                {{ prerequisiteCount(course) ?? '—' }}
              </dd>
            </div>
          </dl>

          <p v-if="course.description" class="mt-2 text-xs text-slate">
            {{ course.description }}
          </p>

          <div v-if="props.canManage" class="mt-3 flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              :aria-label="`Edit ${course.code}`"
              @click="emit('edit', course)"
            >
              Edit
            </Button>
            <Button
              v-if="!course.archived"
              variant="ghost"
              size="sm"
              :aria-label="`Archive ${course.code}`"
              @click="emit('archive', course)"
            >
              Archive
            </Button>
            <Button
              v-else
              variant="ghost"
              size="sm"
              :disabled="props.busyId === course.id"
              :aria-busy="props.busyId === course.id"
              :aria-label="`Restore ${course.code}`"
              @click="emit('restore', course)"
            >
              {{ props.busyId === course.id ? 'Restoring…' : 'Restore' }}
            </Button>
          </div>
        </li>
      </ul>
    </template>
  </div>
</template>
