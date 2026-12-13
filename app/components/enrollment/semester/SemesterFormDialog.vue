<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { api } from '@/lib/api'
import EnrollmentDialog from '../shell/EnrollmentDialog.vue'
import EnrollmentAlert from '../shell/EnrollmentAlert.vue'
import EnrollmentFieldError from '../shell/EnrollmentFieldError.vue'
import Button from '@/components/ui/Button.vue'
import Input from '@/components/ui/Input.vue'
import Label from '@/components/ui/Label.vue'
import Select from '@/components/ui/Select.vue'
import {
  SEMESTER_STATUSES,
  TERMS,
  enrollmentErrorMessage,
  focusById,
  fromDateInput,
  fromDateTimeInput,
  toDateInput,
  toDateTimeInput,
  type Semester
} from '../shell/enrollment-ui'

interface Props {
  semester?: Semester | null
}

const props = withDefaults(defineProps<Props>(), {
  semester: null
})

const emit = defineEmits<{
  close: []
  saved: [message: string]
}>()

const uid = useId()
const formId = `semester-form-${uid}`
const formErrorId = `semester-form-error-${uid}`

function inputId(field: string): string {
  return `semester-${uid}-${field}`
}

function errorId(field: string): string {
  return `semester-${uid}-${field}-error`
}

function hintId(field: string): string {
  return `semester-${uid}-${field}-hint`
}

const form = ref({
  academicYear: props.semester?.academicYear ?? '',
  term: props.semester?.term ?? '',
  startsOn: toDateInput(props.semester?.startsOn),
  endsOn: toDateInput(props.semester?.endsOn),
  enrollmentOpensAt: toDateTimeInput(props.semester?.enrollmentOpensAt),
  enrollmentClosesAt: toDateTimeInput(props.semester?.enrollmentClosesAt),
  addDropDeadline: toDateInput(props.semester?.addDropDeadline),
  maxUnits: String(props.semester?.maxUnits ?? 24),
  status: props.semester?.status ?? 'planned'
})

const errors = ref<Record<string, string>>({})
const formError = ref('')
const busy = ref(false)
const submitted = ref(false)

const termName = computed(() => {
  const term = form.value.term === 'first'
    ? 'First Semester'
    : form.value.term === 'second'
      ? 'Second Semester'
      : form.value.term === 'summer'
        ? 'Summer'
        : 'Semester'
  const year = form.value.academicYear.trim()
  return year ? `${term} ${year}` : term
})

function buildErrors(): Record<string, string> {
  const next: Record<string, string> = {}
  const year = form.value.academicYear.trim()
  if (!year) {
    next.academicYear = 'Enter the academic year.'
  } else if (!/^\d{4}(-\d{4})?$/.test(year)) {
    next.academicYear = 'Use a year like 2026 or a range like 2026-2027.'
  } else if (year.includes('-')) {
    const [first, second] = year.split('-')
    if (Number(second) !== Number(first) + 1) {
      next.academicYear = 'The second year must immediately follow the first.'
    }
  }

  if (!form.value.term) next.term = 'Choose the term.'
  if (!form.value.startsOn) next.startsOn = 'Choose the start date.'
  if (!form.value.endsOn) {
    next.endsOn = 'Choose the end date.'
  } else if (form.value.startsOn && form.value.endsOn <= form.value.startsOn) {
    next.endsOn = 'The end date must be after the start date.'
  }

  if (form.value.enrollmentOpensAt && form.value.enrollmentClosesAt
    && form.value.enrollmentClosesAt <= form.value.enrollmentOpensAt) {
    next.enrollmentClosesAt = 'The enrollment window must close after it opens.'
  }

  if (form.value.addDropDeadline) {
    if (form.value.startsOn && form.value.addDropDeadline < form.value.startsOn) {
      next.addDropDeadline = 'The add/drop deadline cannot be before the semester starts.'
    } else if (form.value.endsOn && form.value.addDropDeadline > form.value.endsOn) {
      next.addDropDeadline = 'The add/drop deadline cannot be after the semester ends.'
    }
  }

  const maxUnits = Number(form.value.maxUnits)
  if (!Number.isInteger(maxUnits) || maxUnits < 1 || maxUnits > 60) {
    next.maxUnits = 'Enter a whole number between 1 and 60.'
  }

  if (!SEMESTER_STATUSES.some(status => status.value === form.value.status)) {
    next.status = 'Choose a status.'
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
  if (/overlap/i.test(message)) {
    errors.value.startsOn = message
  } else if (/academic year/i.test(message)) {
    errors.value.academicYear = message
  } else if (/end after|longer than|end date/i.test(message)) {
    errors.value.endsOn = message
  } else if (/valid dates/i.test(message)) {
    errors.value.startsOn = message
  } else if (/enrollment window/i.test(message)) {
    errors.value.enrollmentClosesAt = message
  } else if (/add\/drop/i.test(message)) {
    errors.value.addDropDeadline = message
  } else if (/max units/i.test(message)) {
    errors.value.maxUnits = message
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
      name: termName.value,
      academicYear: form.value.academicYear.trim(),
      term: form.value.term,
      startsOn: fromDateInput(form.value.startsOn),
      endsOn: fromDateInput(form.value.endsOn),
      enrollmentOpensAt: fromDateTimeInput(form.value.enrollmentOpensAt),
      enrollmentClosesAt: fromDateTimeInput(form.value.enrollmentClosesAt),
      addDropDeadline: fromDateInput(form.value.addDropDeadline),
      maxUnits: Number(form.value.maxUnits),
      status: form.value.status
    }

    if (props.semester) {
      await api.patch(`/enrollment/semesters/${props.semester.id}`, body)
      emit('saved', `${termName.value} updated.`)
    } else {
      await api.post('/enrollment/semesters', body)
      emit('saved', `${termName.value} created.`)
    }
  } catch (err: unknown) {
    applyServerError(enrollmentErrorMessage(err, 'Could not save the semester.'))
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
    :title="props.semester ? 'Edit semester' : 'New semester'"
    description="Set the term, dates, enrollment window and limits students will see."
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
          <Label :for="inputId('academicYear')">
            Academic year
            <span class="text-danger" aria-hidden="true">*</span>
            <span class="sr-only">(required)</span>
          </Label>
          <Input
            :id="inputId('academicYear')"
            v-model="form.academicYear"
            placeholder="2026-2027"
            autocomplete="off"
            :aria-invalid="errors.academicYear ? 'true' : undefined"
            :aria-describedby="describedBy('academicYear', 'format')"
          />
          <p :id="hintId('format')" class="mt-1 text-xs text-slate">
            Format: 2026-2027.
          </p>
          <EnrollmentFieldError :id="errorId('academicYear')" :message="errors.academicYear" />
        </div>

        <div>
          <Label :for="inputId('term')">
            Term
            <span class="text-danger" aria-hidden="true">*</span>
            <span class="sr-only">(required)</span>
          </Label>
          <Select
            :id="inputId('term')"
            v-model="form.term"
            :aria-invalid="errors.term ? 'true' : undefined"
            :aria-describedby="describedBy('term')"
          >
            <option value="">
              Choose a term
            </option>
            <option v-for="term in TERMS" :key="term.value" :value="term.value">
              {{ term.label }}
            </option>
          </Select>
          <EnrollmentFieldError :id="errorId('term')" :message="errors.term" />
        </div>

        <div>
          <Label :for="inputId('startsOn')">
            Semester starts
            <span class="text-danger" aria-hidden="true">*</span>
            <span class="sr-only">(required)</span>
          </Label>
          <Input
            :id="inputId('startsOn')"
            v-model="form.startsOn"
            type="date"
            :aria-invalid="errors.startsOn ? 'true' : undefined"
            :aria-describedby="describedBy('startsOn')"
          />
          <EnrollmentFieldError :id="errorId('startsOn')" :message="errors.startsOn" />
        </div>

        <div>
          <Label :for="inputId('endsOn')">
            Semester ends
            <span class="text-danger" aria-hidden="true">*</span>
            <span class="sr-only">(required)</span>
          </Label>
          <Input
            :id="inputId('endsOn')"
            v-model="form.endsOn"
            type="date"
            :aria-invalid="errors.endsOn ? 'true' : undefined"
            :aria-describedby="describedBy('endsOn', 'ends')"
          />
          <p :id="hintId('ends')" class="mt-1 text-xs text-slate">
            The end date is the first day after the term.
          </p>
          <EnrollmentFieldError :id="errorId('endsOn')" :message="errors.endsOn" />
        </div>

        <div>
          <Label :for="inputId('enrollmentOpensAt')">Enrollment opens</Label>
          <Input
            :id="inputId('enrollmentOpensAt')"
            v-model="form.enrollmentOpensAt"
            type="datetime-local"
            :aria-invalid="errors.enrollmentOpensAt ? 'true' : undefined"
            :aria-describedby="describedBy('enrollmentOpensAt')"
          />
          <EnrollmentFieldError :id="errorId('enrollmentOpensAt')" :message="errors.enrollmentOpensAt" />
        </div>

        <div>
          <Label :for="inputId('enrollmentClosesAt')">Enrollment closes</Label>
          <Input
            :id="inputId('enrollmentClosesAt')"
            v-model="form.enrollmentClosesAt"
            type="datetime-local"
            :aria-invalid="errors.enrollmentClosesAt ? 'true' : undefined"
            :aria-describedby="describedBy('enrollmentClosesAt')"
          />
          <EnrollmentFieldError :id="errorId('enrollmentClosesAt')" :message="errors.enrollmentClosesAt" />
        </div>

        <div>
          <Label :for="inputId('addDropDeadline')">Add/drop deadline</Label>
          <Input
            :id="inputId('addDropDeadline')"
            v-model="form.addDropDeadline"
            type="date"
            :aria-invalid="errors.addDropDeadline ? 'true' : undefined"
            :aria-describedby="describedBy('addDropDeadline')"
          />
          <EnrollmentFieldError :id="errorId('addDropDeadline')" :message="errors.addDropDeadline" />
        </div>

        <div>
          <Label :for="inputId('maxUnits')">Maximum units</Label>
          <Input
            :id="inputId('maxUnits')"
            v-model="form.maxUnits"
            type="number"
            min="1"
            max="60"
            inputmode="numeric"
            :aria-invalid="errors.maxUnits ? 'true' : undefined"
            :aria-describedby="describedBy('maxUnits', 'max-units')"
          />
          <p :id="hintId('max-units')" class="mt-1 text-xs text-slate">
            Per student, per term (1–60).
          </p>
          <EnrollmentFieldError :id="errorId('maxUnits')" :message="errors.maxUnits" />
        </div>

        <div class="sm:col-span-2">
          <Label :for="inputId('status')">Status</Label>
          <Select
            :id="inputId('status')"
            v-model="form.status"
            :aria-invalid="errors.status ? 'true' : undefined"
            :aria-describedby="describedBy('status')"
          >
            <option v-for="status in SEMESTER_STATUSES" :key="status.value" :value="status.value">
              {{ status.label }}
            </option>
          </Select>
          <EnrollmentFieldError :id="errorId('status')" :message="errors.status" />
        </div>
      </div>

      <p class="rounded-lg bg-paper px-3 py-2 text-xs text-slate">
        Saved as <span class="font-semibold text-navy">{{ termName }}</span>.
        Activate it from the semester list to make it the current term.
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
        {{ busy ? 'Saving…' : props.semester ? 'Save changes' : 'Create semester' }}
      </Button>
    </template>
  </EnrollmentDialog>
</template>
