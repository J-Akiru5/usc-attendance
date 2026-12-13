<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { api } from '@/lib/api'
import EnrollmentDialog from '../shell/EnrollmentDialog.vue'
import EnrollmentAlert from '../shell/EnrollmentAlert.vue'
import EnrollmentFieldError from '../shell/EnrollmentFieldError.vue'
import PrerequisiteEditor from './PrerequisiteEditor.vue'
import Button from '@/components/ui/Button.vue'
import Input from '@/components/ui/Input.vue'
import Label from '@/components/ui/Label.vue'
import Select from '@/components/ui/Select.vue'
import {
  enrollmentErrorMessage,
  focusById,
  type Course,
  type CourseCollege
} from '../shell/enrollment-ui'

interface Props {
  course?: Course | null
  courses: Course[]
  colleges: CourseCollege[]
}

const props = withDefaults(defineProps<Props>(), {
  course: null
})

const emit = defineEmits<{
  close: []
  saved: [message: string]
}>()

const uid = useId()
const formId = `course-form-${uid}`
const formErrorId = `course-form-error-${uid}`

function inputId(field: string): string {
  return `course-${uid}-${field}`
}

function errorId(field: string): string {
  return `course-${uid}-${field}-error`
}

function hintId(field: string): string {
  return `course-${uid}-${field}-hint`
}

const form = ref({
  code: props.course?.code ?? '',
  title: props.course?.title ?? '',
  units: String(props.course?.units ?? 3),
  collegeId: props.course?.collegeId ?? props.course?.college?.id ?? '',
  description: props.course?.description ?? ''
})

const errors = ref<Record<string, string>>({})
const formError = ref('')
const busy = ref(false)
const submitted = ref(false)

const title = computed(() => props.course ? 'Edit course' : 'New course')
const targetCode = computed(() => form.value.code.trim().toUpperCase() || 'this course')
const staleCollege = computed<CourseCollege | null>(() => {
  if (props.colleges.length === 0 || !form.value.collegeId) return null
  if (props.colleges.some(college => college.id === form.value.collegeId)) return null
  return props.course?.college ?? { id: form.value.collegeId, code: 'Archived college', name: 'Choose a replacement' }
})

function buildErrors(): Record<string, string> {
  const next: Record<string, string> = {}
  const code = form.value.code.trim().toUpperCase()
  if (!code) {
    next.code = 'Enter the course code.'
  } else if (!/^[A-Z0-9][A-Z0-9 -]{1,15}$/.test(code)) {
    next.code = 'Use 2–16 letters, digits, spaces or dashes (for example IT 101).'
  } else if (props.courses.some(course => course.id !== props.course?.id && course.code.toUpperCase() === code)) {
    next.code = 'A course with this code already exists. Course codes are unique across the campus.'
  }

  const courseTitle = form.value.title.trim()
  if (!courseTitle) next.title = 'Enter the course title.'
  else if (courseTitle.length < 3) next.title = 'Use at least 3 characters.'
  else if (courseTitle.length > 120) next.title = 'Keep the title under 120 characters.'

  const units = Number(form.value.units)
  if (!Number.isInteger(units) || units < 1 || units > 24) {
    next.units = 'Enter a whole number between 1 and 24.'
  }

  if (form.value.collegeId && props.colleges.length > 0 && !props.colleges.some(college => college.id === form.value.collegeId)) {
    next.collegeId = 'The current college is archived. Choose another college or General education.'
  }

  if (form.value.description.length > 2000) {
    next.description = 'Keep the description under 2000 characters.'
  }

  return next
}

watch(form, () => {
  if (submitted.value) {
    errors.value = buildErrors()
    formError.value = ''
  }
}, { deep: true })

function describedBy(field: string, hint = ''): string | undefined {
  const ids = [errors.value[field] ? errorId(field) : '', hint ? hintId(field) : ''].filter(Boolean)
  return ids.length > 0 ? ids.join(' ') : undefined
}

function applyServerError(message: string) {
  if (/course code/i.test(message)) {
    errors.value.code = message
  } else if (/code/i.test(message) && /(exist|unique|duplicate)/i.test(message)) {
    errors.value.code = message
  } else if (/title/i.test(message)) {
    errors.value.title = message
  } else if (/unit/i.test(message)) {
    errors.value.units = message
  } else if (/college/i.test(message)) {
    errors.value.collegeId = message
  } else if (/description/i.test(message)) {
    errors.value.description = message
  } else {
    formError.value = message
  }
}

async function submit() {
  if (busy.value) return
  submitted.value = true
  formError.value = ''
  errors.value = buildErrors()

  const firstError = Object.keys(errors.value)[0]
  if (firstError) {
    await nextTick()
    focusById(inputId(firstError))
    return
  }

  busy.value = true
  try {
    const body = {
      code: form.value.code.trim().toUpperCase(),
      title: form.value.title.trim(),
      units: Number(form.value.units),
      collegeId: form.value.collegeId || null,
      description: form.value.description.trim() || null
    }

    if (props.course) {
      await api.patch(`/enrollment/courses/${props.course.id}`, body)
      emit('saved', `${targetCode.value} updated.`)
    } else {
      await api.post('/enrollment/courses', body)
      emit('saved', `${targetCode.value} created. Open it again to add prerequisites.`)
    }
  } catch (err: unknown) {
    applyServerError(enrollmentErrorMessage(err, 'Could not save the course.'))
    await nextTick()
    const field = Object.keys(errors.value)[0]
    if (field) focusById(inputId(field))
    else focusById(formErrorId)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <EnrollmentDialog
    :title="title"
    description="Catalog details are shared by every program that uses this course."
    :busy="busy"
    size="lg"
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

      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <Label :for="inputId('code')">
            Course code
            <span class="text-danger" aria-hidden="true">*</span>
            <span class="sr-only">(required)</span>
          </Label>
          <Input
            :id="inputId('code')"
            v-model="form.code"
            placeholder="IT 101"
            autocomplete="off"
            :aria-invalid="errors.code ? 'true' : undefined"
            :aria-describedby="describedBy('code', 'code')"
          />
          <p :id="hintId('code')" class="mt-1 text-xs text-slate">
            Unique across the campus.
          </p>
          <EnrollmentFieldError :id="errorId('code')" :message="errors.code" />
        </div>

        <div>
          <Label :for="inputId('units')">
            Units
            <span class="text-danger" aria-hidden="true">*</span>
            <span class="sr-only">(required)</span>
          </Label>
          <Input
            :id="inputId('units')"
            v-model="form.units"
            type="number"
            min="1"
            max="24"
            inputmode="numeric"
            :aria-invalid="errors.units ? 'true' : undefined"
            :aria-describedby="describedBy('units')"
          />
          <EnrollmentFieldError :id="errorId('units')" :message="errors.units" />
        </div>

        <div class="sm:col-span-2">
          <Label :for="inputId('title')">
            Course title
            <span class="text-danger" aria-hidden="true">*</span>
            <span class="sr-only">(required)</span>
          </Label>
          <Input
            :id="inputId('title')"
            v-model="form.title"
            placeholder="Introduction to Information Technology"
            autocomplete="off"
            :aria-invalid="errors.title ? 'true' : undefined"
            :aria-describedby="describedBy('title')"
          />
          <EnrollmentFieldError :id="errorId('title')" :message="errors.title" />
        </div>

        <div class="sm:col-span-2">
          <Label :for="inputId('collegeId')">College</Label>
          <Select
            :id="inputId('collegeId')"
            v-model="form.collegeId"
            :aria-invalid="errors.collegeId ? 'true' : undefined"
            :aria-describedby="describedBy('collegeId', 'college')"
          >
            <option value="">
              General education — no college
            </option>
            <option v-if="staleCollege" :value="staleCollege.id" disabled>
              {{ staleCollege.code }} — {{ staleCollege.name }} (archived)
            </option>
            <option v-for="college in props.colleges" :key="college.id" :value="college.id">
              {{ college.code }} — {{ college.name }}
            </option>
          </Select>
          <p :id="hintId('college')" class="mt-1 text-xs text-slate">
            Leave blank for a course open to every program.
          </p>
          <EnrollmentFieldError :id="errorId('collegeId')" :message="errors.collegeId" />
        </div>

        <div class="sm:col-span-2">
          <Label :for="inputId('description')">Description</Label>
          <textarea
            :id="inputId('description')"
            v-model="form.description"
            rows="3"
            placeholder="Optional catalog description"
            class="w-full rounded-lg border border-line bg-paper-panel px-3 py-2 text-sm text-ink placeholder:text-slate focus:border-navy focus:outline-none focus:ring-2 focus:ring-navy/20"
            :aria-invalid="errors.description ? 'true' : undefined"
            :aria-describedby="describedBy('description', 'description')"
          />
          <p :id="hintId('description')" class="mt-1 text-xs text-slate">
            Optional. Up to 2000 characters.
          </p>
          <EnrollmentFieldError :id="errorId('description')" :message="errors.description" />
        </div>
      </div>

      <PrerequisiteEditor
        v-if="props.course && !props.course.archived"
        :key="props.course.id"
        :course-id="props.course.id"
        :courses="props.courses"
      />
      <p v-else-if="props.course?.archived" class="rounded-lg bg-paper px-3 py-2 text-xs text-slate">
        This course is archived. Restore it from the course list before editing prerequisites.
      </p>
      <p v-else class="rounded-lg bg-paper px-3 py-2 text-xs text-slate">
        Save the course first, then reopen it to add prerequisites.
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
        :disabled="busy"
        :aria-busy="busy"
      >
        {{ busy ? 'Saving…' : props.course ? 'Save changes' : 'Create course' }}
      </Button>
    </template>
  </EnrollmentDialog>
</template>
