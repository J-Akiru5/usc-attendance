<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { api } from '@/lib/api'
import EnrollmentAlert from '../shell/EnrollmentAlert.vue'
import EnrollmentFieldError from '../shell/EnrollmentFieldError.vue'
import EnrollmentLoadingState from '../shell/EnrollmentLoadingState.vue'
import Button from '@/components/ui/Button.vue'
import Label from '@/components/ui/Label.vue'
import Select from '@/components/ui/Select.vue'
import {
  apiStatus,
  enrollmentErrorMessage,
  focusById,
  readList,
  resolvePrerequisiteCourse,
  type Course,
  type CoursePrerequisiteEdge
} from '../shell/enrollment-ui'

interface Props {
  courseId: string
  courses: Course[]
}

const props = defineProps<Props>()

const uid = useId()
const headingId = `prerequisites-heading-${uid}`
const selectId = `prerequisite-select-${uid}`
const selectErrorId = `prerequisite-select-error-${uid}`

const entries = ref<CoursePrerequisiteEdge[]>([])
const loading = ref(true)
const loadError = ref('')
const addError = ref('')
const actionError = ref('')
const notice = ref('')
const selected = ref('')
const adding = ref(false)
const removingId = ref('')

const options = computed(() => {
  const used = new Set(entries.value.map(entry => entry.prerequisiteCourseId))
  return props.courses
    .filter(course => course.id !== props.courseId && !course.archived && !used.has(course.id))
    .slice()
    .sort((a, b) => a.code.localeCompare(b.code))
})

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const payload = await api.get<unknown>(`/enrollment/courses/${props.courseId}/prerequisites`)
    entries.value = readList<CoursePrerequisiteEdge>(payload, 'prerequisites', 'rows')
  } catch (err: unknown) {
    loadError.value = enrollmentErrorMessage(err, 'Could not load prerequisites.')
  } finally {
    loading.value = false
  }
}

onMounted(load)

function courseFor(edge: CoursePrerequisiteEdge): Course | null {
  return resolvePrerequisiteCourse(edge, props.courses)
}

async function add() {
  addError.value = ''
  actionError.value = ''
  notice.value = ''
  if (!selected.value) {
    addError.value = 'Choose a course to add as a prerequisite.'
    await focusFirstError()
    return
  }
  if (selected.value === props.courseId) {
    addError.value = 'A course cannot be its own prerequisite.'
    await focusFirstError()
    return
  }
  if (entries.value.some(entry => entry.prerequisiteCourseId === selected.value)) {
    addError.value = 'That course is already a prerequisite.'
    await focusFirstError()
    return
  }

  adding.value = true
  try {
    await api.post(`/enrollment/courses/${props.courseId}/prerequisites`, {
      prerequisiteCourseId: selected.value
    })
    selected.value = ''
    await load()
    notice.value = 'Prerequisite added.'
  } catch (err: unknown) {
    addError.value = enrollmentErrorMessage(err, 'Could not add the prerequisite.')
  } finally {
    adding.value = false
  }
}

async function focusFirstError() {
  await nextTick()
  focusById(selectId)
}

async function remove(edge: CoursePrerequisiteEdge) {
  if (removingId.value) return
  removingId.value = edge.id
  addError.value = ''
  actionError.value = ''
  notice.value = ''
  const path = (prerequisiteId: string) => `/enrollment/courses/${props.courseId}/prerequisites/${prerequisiteId}`
  try {
    try {
      await api.delete(path(edge.id))
    } catch (err: unknown) {
      // Accept either the edge id or the prerequisite course id for this route.
      if (apiStatus(err) !== 404) throw err
      await api.delete(path(edge.prerequisiteCourseId))
    }
    await load()
    notice.value = 'Prerequisite removed.'
  } catch (err: unknown) {
    actionError.value = enrollmentErrorMessage(err, 'Could not remove the prerequisite.')
  } finally {
    removingId.value = ''
  }
}
</script>

<template>
  <section :aria-labelledby="headingId" class="border-t border-line pt-4">
    <h3 :id="headingId" class="text-sm font-semibold text-navy">
      Prerequisites
    </h3>
    <p class="mt-1 text-xs text-slate">
      A completed course satisfies the requirement. Add the subjects a student must pass first.
    </p>

    <EnrollmentAlert v-if="loadError" variant="error" class="mt-3">
      <div class="flex flex-wrap items-center gap-2">
        <span>{{ loadError }}</span>
        <Button variant="outline" size="sm" @click="load">
          Try again
        </Button>
      </div>
    </EnrollmentAlert>
    <EnrollmentAlert v-else-if="notice" variant="success" class="mt-3">
      {{ notice }}
    </EnrollmentAlert>
    <EnrollmentAlert v-if="actionError" variant="error" class="mt-3">
      {{ actionError }}
    </EnrollmentAlert>

    <div v-if="loading" class="mt-3">
      <EnrollmentLoadingState label="Loading prerequisites" :rows="2" />
    </div>

    <ul v-else-if="entries.length > 0" class="mt-3 divide-y divide-line rounded-lg border border-line">
      <li
        v-for="edge in entries"
        :key="edge.id"
        class="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
      >
        <span class="min-w-0">
          <span class="font-mono text-xs text-slate">{{ courseFor(edge)?.code ?? 'Unknown course' }}</span>
          <span class="ml-2 text-sm text-navy">{{ courseFor(edge)?.title ?? edge.prerequisiteCourseId }}</span>
        </span>
        <Button
          variant="ghost"
          size="sm"
          :disabled="removingId === edge.id"
          :aria-busy="removingId === edge.id"
          :aria-label="`Remove prerequisite ${courseFor(edge)?.code ?? 'course'}`"
          @click="remove(edge)"
        >
          {{ removingId === edge.id ? 'Removing…' : 'Remove' }}
        </Button>
      </li>
    </ul>
    <p v-else class="mt-3 text-sm text-slate">
      No prerequisites.
    </p>

    <div class="mt-4 flex flex-col gap-2 sm:flex-row sm:items-end">
      <div class="min-w-0 flex-1">
        <Label :for="selectId">Add prerequisite</Label>
        <Select
          :id="selectId"
          v-model="selected"
          :disabled="adding || options.length === 0"
          :aria-invalid="addError ? 'true' : undefined"
          :aria-describedby="addError ? selectErrorId : undefined"
        >
          <option value="">
            {{ options.length === 0 ? 'No courses available' : 'Choose a course' }}
          </option>
          <option v-for="course in options" :key="course.id" :value="course.id">
            {{ course.code }} — {{ course.title }}
          </option>
        </Select>
        <EnrollmentFieldError :id="selectErrorId" :message="addError" />
      </div>
      <Button
        type="button"
        :disabled="adding || options.length === 0"
        :aria-busy="adding"
        @click="add"
      >
        {{ adding ? 'Adding…' : 'Add' }}
      </Button>
    </div>
  </section>
</template>
