<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { api } from '@/lib/api'
import EnrollmentDialog from '../shell/EnrollmentDialog.vue'
import EnrollmentAlert from '../shell/EnrollmentAlert.vue'
import EnrollmentFieldError from '../shell/EnrollmentFieldError.vue'
import Button from '@/components/ui/Button.vue'
import Label from '@/components/ui/Label.vue'
import Select from '@/components/ui/Select.vue'
import {
  enrollmentErrorMessage,
  focusById,
  termLabel,
  type AcademicProgram,
  type Course,
  type CurriculumEntry,
  type EnrollmentTerm
} from '../shell/enrollment-ui'

interface Props {
  program: AcademicProgram
  yearLevel: number
  defaultTerm: EnrollmentTerm
  courses: Course[]
  entries: CurriculumEntry[]
}

const props = defineProps<Props>()

const emit = defineEmits<{
  close: []
  saved: [message: string]
}>()

const uid = useId()
const formId = `curriculum-add-${uid}`
const formErrorId = `curriculum-add-error-${uid}`
const courseId = `curriculum-course-${uid}`
const courseErrorId = `curriculum-course-error-${uid}`

const form = ref({
  term: props.defaultTerm as string,
  courseId: '',
  required: true
})

const errors = ref<Record<string, string>>({})
const formError = ref('')
const busy = ref(false)

const usedCourseIds = computed(() => new Set(
  props.entries
    .filter(entry => entry.term === form.value.term)
    .map(entry => entry.courseId)
))

const activeCourses = computed(() => props.courses.filter(course => !course.archived))

const allAdded = computed(() => activeCourses.value.length > 0
  && activeCourses.value.every(course => usedCourseIds.value.has(course.id)))

const options = computed(() => activeCourses.value
  .filter(course => !usedCourseIds.value.has(course.id))
  .slice()
  .sort((a, b) => a.code.localeCompare(b.code)))

const selectedCourse = computed(() => props.courses.find(course => course.id === form.value.courseId) ?? null)

watch(() => form.value.courseId, () => {
  errors.value = {}
  formError.value = ''
})

function buildErrors(): Record<string, string> {
  const next: Record<string, string> = {}
  if (!form.value.courseId) {
    next.courseId = 'Choose a course.'
  } else if (usedCourseIds.value.has(form.value.courseId)) {
    next.courseId = 'That course is already in this term.'
  }
  return next
}

async function submit() {
  if (busy.value) return
  formError.value = ''
  errors.value = buildErrors()

  const firstError = Object.keys(errors.value)[0]
  if (firstError) {
    await nextTick()
    focusById(courseId)
    return
  }

  busy.value = true
  try {
    await api.post('/enrollment/curriculum', {
      programId: props.program.id,
      courseId: form.value.courseId,
      yearLevel: props.yearLevel,
      term: form.value.term,
      required: form.value.required
    })
    const label = selectedCourse.value ? `${selectedCourse.value.code} added to ${termLabel(form.value.term)}.` : 'Course added to the curriculum.'
    emit('saved', label)
  } catch (err: unknown) {
    const message = enrollmentErrorMessage(err, 'Could not add the course to the curriculum.')
    if (/already|duplicate|exists|unique/i.test(message)) {
      errors.value.courseId = message
      await nextTick()
      focusById(courseId)
    } else {
      formError.value = message
      await nextTick()
      focusById(formErrorId)
    }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <EnrollmentDialog
    title="Add a course to the curriculum"
    :description="`${props.program.code} · Year ${props.yearLevel}`"
    :busy="busy"
    @close="emit('close')"
  >
    <form
      :id="formId"
      novalidate
      class="space-y-4"
      @submit.prevent="submit"
    >
      <div v-if="formError" :id="formErrorId" tabindex="-1">
        <EnrollmentAlert variant="error">
          {{ formError }}
        </EnrollmentAlert>
      </div>

      <div>
        <p class="text-sm font-medium text-navy">
          Term
        </p>
        <p class="mt-1 rounded-lg bg-paper px-3 py-2 text-sm text-navy">
          {{ termLabel(form.term) }}
        </p>
      </div>

      <div>
        <Label :for="courseId">
          Course
          <span class="text-danger" aria-hidden="true">*</span>
          <span class="sr-only">(required)</span>
        </Label>
        <Select
          :id="courseId"
          v-model="form.courseId"
          :disabled="busy || options.length === 0"
          :aria-invalid="errors.courseId ? 'true' : undefined"
          :aria-describedby="errors.courseId ? courseErrorId : undefined"
        >
          <option value="">
            {{ options.length === 0
              ? allAdded ? 'Every active course is already in this term' : 'No courses available'
              : 'Choose a course' }}
          </option>
          <option v-for="course in options" :key="course.id" :value="course.id">
            {{ course.code }} — {{ course.title }} ({{ course.units }} units)
          </option>
        </Select>
        <EnrollmentFieldError :id="courseErrorId" :message="errors.courseId" />
        <p v-if="options.length === 0" class="mt-1 text-xs text-slate">
          {{ allAdded
            ? 'Remove a course from this term, or add a new course in the Courses tab.'
            : 'Add a course from the Courses tab, or retry the catalog on the Curriculum page.' }}
        </p>
      </div>

      <Label :for="`curriculum-required-${uid}`" class="flex items-center gap-2 text-sm text-navy">
        <input
          :id="`curriculum-required-${uid}`"
          v-model="form.required"
          type="checkbox"
          class="h-4 w-4 rounded border-line accent-navy focus:ring-2 focus:ring-navy/20"
        >
        Required course
      </Label>
      <p class="text-xs text-slate">
        Uncheck for an elective. This only labels the curriculum entry; it does not change the catalog.
      </p>
    </form>

    <template #footer>
      <Button variant="outline" :disabled="busy" @click="emit('close')">
        Cancel
      </Button>
      <Button
        type="submit"
        :form="formId"
        variant="gold"
        :disabled="busy || options.length === 0"
        :aria-busy="busy"
      >
        {{ busy ? 'Adding…' : 'Add course' }}
      </Button>
    </template>
  </EnrollmentDialog>
</template>
