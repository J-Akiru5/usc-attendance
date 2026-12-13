<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId, watch } from 'vue'
import Button from '@/components/ui/Button.vue'
import Label from '@/components/ui/Label.vue'
import MeetingEditor from './MeetingEditor.vue'
import type {
  AcademicCollege,
  CourseOption,
  Meeting,
  Offering,
  OfferingPayload,
  Semester
} from './utils'
import { OFFERING_STATUSES, meetingsOverlap, semesterLabel } from './utils'

const props = defineProps<{
  open: boolean
  semester: Semester | null
  offering: Offering | null
  courses: CourseOption[]
  colleges: AcademicCollege[]
  otherOfferings: Offering[]
  saving: boolean
  serverError: string
}>()

const emit = defineEmits<{
  close: []
  save: [payload: OfferingPayload]
}>()

const uid = useId()
const dialog = ref<HTMLDialogElement | null>(null)
const errors = ref<Record<string, string>>({})
const meetings = ref<Meeting[]>([])

const form = ref({
  courseId: '',
  programId: '',
  collegeId: '',
  yearLevel: '',
  sectionId: '',
  instructorName: '',
  capacity: '',
  status: 'open',
  notes: ''
})

const titleId = `${uid}-title`
const descriptionId = `${uid}-description`

const courseOptions = computed(() => props.courses.filter(course => !course.archived))

interface SectionChoice {
  id: string
  name: string
  yearLevel: number
  programId: string
  programCode: string
  programName: string
  collegeId: string
  collegeCode: string
}

const sectionChoices = computed<SectionChoice[]>(() => props.colleges.flatMap(college =>
  college.programs.flatMap(program =>
    program.sections.map(section => ({
      id: section.id,
      name: section.name,
      yearLevel: section.yearLevel,
      programId: program.id,
      programCode: program.code,
      programName: program.name,
      collegeId: college.id,
      collegeCode: college.code
    }))
  )
))

const availableSections = computed(() => sectionChoices.value.filter((choice) => {
  if (form.value.programId && choice.programId !== form.value.programId) return false
  if (form.value.yearLevel && String(choice.yearLevel) !== form.value.yearLevel) return false
  return true
}))

const programChoices = computed(() => props.colleges.flatMap(college =>
  college.programs.map(program => ({
    id: program.id,
    code: program.code,
    name: program.name,
    collegeId: college.id,
    yearLevels: program.yearLevels
  }))
))

const selectedProgram = computed(() =>
  programChoices.value.find(program => program.id === form.value.programId) ?? null
)

const yearOptions = computed(() =>
  Array.from({ length: selectedProgram.value?.yearLevels ?? 6 }, (_, index) => index + 1)
)

const selectedCourse = computed(() => courseOptions.value.find(course => course.id === form.value.courseId) ?? null)

const otherMeetings = computed(() => props.otherOfferings
  .filter(offering => offering.id !== props.offering?.id && !offering.archived && offering.status !== 'cancelled')
  .map(offering => ({
    label: `${offering.course?.code ?? 'Course'}${offering.section?.name ? ` (${offering.section.name})` : ''}`,
    meetings: offering.meetings ?? []
  })))

function populate() {
  const offering = props.offering
  const sectionChoice = offering?.sectionId
    ? sectionChoices.value.find(choice => choice.id === offering.sectionId)
    : null
  form.value = {
    courseId: offering?.courseId ?? '',
    programId: offering?.programId ?? sectionChoice?.programId ?? '',
    collegeId: offering?.collegeId ?? sectionChoice?.collegeId ?? '',
    yearLevel: offering?.yearLevel ? String(offering.yearLevel) : (sectionChoice ? String(sectionChoice.yearLevel) : ''),
    sectionId: offering?.sectionId ?? '',
    instructorName: offering?.instructorName ?? '',
    capacity: offering?.capacity !== null && offering?.capacity !== undefined ? String(offering.capacity) : '',
    status: offering?.status ?? 'open',
    notes: offering?.notes ?? ''
  }
  meetings.value = (offering?.meetings ?? []).map(meeting => ({ ...meeting }))
  errors.value = {}
}

async function show() {
  await nextTick()
  if (dialog.value && !dialog.value.open) dialog.value.showModal()
}

watch(() => props.open, (open) => {
  if (open) {
    populate()
    void show()
  } else if (dialog.value?.open) {
    dialog.value.close()
  }
})

onMounted(() => {
  if (props.open) {
    populate()
    void show()
  }
})

function onProgramChange() {
  const program = programChoices.value.find(choice => choice.id === form.value.programId)
  form.value.collegeId = program?.collegeId ?? ''
  const current = sectionChoices.value.find(choice => choice.id === form.value.sectionId)
  if (current && current.programId !== form.value.programId) form.value.sectionId = ''
}

function onYearChange() {
  const current = sectionChoices.value.find(choice => choice.id === form.value.sectionId)
  if (current && String(current.yearLevel) !== form.value.yearLevel) form.value.sectionId = ''
}

function onSectionChange() {
  const choice = sectionChoices.value.find(item => item.id === form.value.sectionId)
  if (!choice) return
  form.value.programId = choice.programId
  form.value.collegeId = choice.collegeId
  form.value.yearLevel = String(choice.yearLevel)
}

function fieldId(name: string): string {
  return `${uid}-${name}`
}

function errorId(name: string): string {
  return `${uid}-${name}-error`
}

function validate(): boolean {
  const next: Record<string, string> = {}
  if (!form.value.courseId) next.courseId = 'Choose the course this class teaches.'
  if (!form.value.status || !(OFFERING_STATUSES as readonly string[]).includes(form.value.status)) {
    next.status = 'Choose open, closed or cancelled.'
  }
  if (form.value.instructorName.trim().length > 120) {
    next.instructorName = 'Keep the instructor name under 120 characters.'
  }
  if (String(form.value.capacity).trim()) {
    const value = Number(form.value.capacity)
    if (!Number.isInteger(value) || value < 0 || value > 1000) {
      next.capacity = 'Capacity must be a whole number between 0 and 1000, or empty for unlimited.'
    }
  }
  meetings.value.forEach((meeting, index) => {
    if (!Number.isInteger(meeting.dayOfWeek) || meeting.dayOfWeek < 1 || meeting.dayOfWeek > 7) {
      next[`meeting-${index}`] = 'Choose a valid meeting day.'
    } else if (!Number.isInteger(meeting.startMinute) || !Number.isInteger(meeting.endMinute)) {
      next[`meeting-${index}`] = 'Choose a start and end time.'
    } else if (meeting.startMinute < 0 || meeting.endMinute > 1440 || meeting.startMinute >= meeting.endMinute) {
      next[`meeting-${index}`] = 'The end time must be after the start time.'
    }
  })

  for (let first = 0; first < meetings.value.length; first += 1) {
    for (let second = first + 1; second < meetings.value.length; second += 1) {
      const a = meetings.value[first]
      const b = meetings.value[second]
      if (!a || !b) continue
      if (meetingsOverlap(a, b)) {
        next.meetings = 'Two meetings in this offering overlap. Adjust the day or times.'
      }
    }
  }
  errors.value = next

  const first = Object.keys(next)[0]
  if (first) {
    void nextTick(() => {
      const target = document.getElementById(fieldId(first))
        ?? (first === 'meetings' ? dialog.value?.querySelector<HTMLElement>('input[type="time"]') : null)
        ?? dialog.value?.querySelector<HTMLElement>('[aria-invalid="true"]')
      target?.focus()
    })
    return false
  }
  return true
}

function submit() {
  if (!validate()) return
  emit('save', {
    courseId: form.value.courseId,
    sectionId: form.value.sectionId || null,
    programId: form.value.programId || null,
    collegeId: form.value.collegeId || null,
    yearLevel: form.value.yearLevel ? Number(form.value.yearLevel) : null,
    instructorName: form.value.instructorName.trim() || null,
    capacity: String(form.value.capacity).trim() ? Number(form.value.capacity) : null,
    status: form.value.status,
    notes: form.value.notes.trim() || null,
    meetings: meetings.value.map(meeting => ({
      ...(meeting.id ? { id: meeting.id } : {}),
      dayOfWeek: meeting.dayOfWeek,
      startMinute: meeting.startMinute,
      endMinute: meeting.endMinute,
      room: meeting.room?.trim() || null
    }))
  })
}

function close() {
  if (props.saving) return
  emit('close')
}

const fieldClass = 'h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20'
const textareaClass = 'min-h-20 w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20'
</script>

<template>
  <dialog
    ref="dialog"
    class="w-full max-w-2xl rounded-2xl border border-line bg-white p-0 text-ink shadow-xl backdrop:bg-black/50"
    :aria-labelledby="titleId"
    :aria-describedby="descriptionId"
    :aria-busy="saving"
    @cancel.prevent="close"
    @click.self="close"
  >
    <form class="max-h-screen space-y-4 overflow-y-auto p-5" novalidate @submit.prevent="submit">
      <div class="flex items-start justify-between gap-3">
        <div>
          <h2 :id="titleId" class="text-xl font-bold font-serif text-navy">
            {{ offering ? 'Edit offering' : 'New offering' }}
          </h2>
          <p :id="descriptionId" class="text-sm text-slate">
            {{ semester ? semesterLabel(semester) : 'Choose a semester first' }}
          </p>
        </div>
        <button
          type="button"
          class="rounded-lg p-2 text-slate hover:bg-paper hover:text-navy"
          aria-label="Close dialog"
          @click="close"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>

      <div v-if="serverError" class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
        {{ serverError }}
      </div>

      <div v-if="Object.keys(errors).length > 0" class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
        <p class="font-semibold">
          Check these fields before saving:
        </p>
        <ul class="mt-1 list-disc space-y-1 pl-5">
          <li v-for="(message, key) in errors" :key="key">
            {{ message }}
          </li>
        </ul>
      </div>

      <div v-if="!semester" class="rounded-lg border border-line bg-paper px-4 py-3 text-sm text-slate">
        Choose a semester on the Offerings page before creating a class.
      </div>

      <div class="space-y-1">
        <Label :for="fieldId('course')">Course</Label>
        <select
          :id="fieldId('course')"
          v-model="form.courseId"
          :class="fieldClass"
          :disabled="saving || !semester"
          :aria-invalid="!!errors.courseId"
          :aria-describedby="errors.courseId ? errorId('course') : undefined"
          autofocus
        >
          <option value="">
            Choose a course
          </option>
          <option v-for="course in courseOptions" :key="course.id" :value="course.id">
            {{ course.code }} — {{ course.title }} ({{ course.units }} unit{{ course.units === 1 ? '' : 's' }})
          </option>
        </select>
        <p v-if="errors.courseId" :id="errorId('course')" class="text-xs text-danger">
          {{ errors.courseId }}
        </p>
        <p v-else-if="courseOptions.length === 0" class="text-xs text-slate">
          No courses are available yet. Add a course in the catalog first.
        </p>
        <p v-else-if="selectedCourse" class="text-xs text-slate">
          {{ selectedCourse.units }} unit{{ selectedCourse.units === 1 ? '' : 's' }}
        </p>
      </div>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div class="space-y-1">
          <Label :for="fieldId('program')">Program</Label>
          <select
            :id="fieldId('program')"
            v-model="form.programId"
            :class="fieldClass"
            :disabled="saving"
            :aria-invalid="!!errors.programId"
            :aria-describedby="errors.programId ? errorId('program') : undefined"
            @change="onProgramChange"
          >
            <option value="">
              Any / irregular
            </option>
            <option v-for="program in programChoices" :key="program.id" :value="program.id">
              {{ program.code }} — {{ program.name }}
            </option>
          </select>
        </div>
        <div class="space-y-1">
          <Label :for="fieldId('yearLevel')">Year level</Label>
          <select
            :id="fieldId('yearLevel')"
            v-model="form.yearLevel"
            :class="fieldClass"
            :disabled="saving"
            @change="onYearChange"
          >
            <option value="">
              Any year
            </option>
            <option v-for="year in yearOptions" :key="year" :value="String(year)">
              Year {{ year }}
            </option>
          </select>
        </div>
        <div class="space-y-1">
          <Label :for="fieldId('section')">Block section</Label>
          <select
            :id="fieldId('section')"
            v-model="form.sectionId"
            :class="fieldClass"
            :disabled="saving"
            @change="onSectionChange"
          >
            <option value="">
              No block section
            </option>
            <option v-for="section in availableSections" :key="section.id" :value="section.id">
              {{ section.programCode }} · {{ section.name }} (Year {{ section.yearLevel }})
            </option>
          </select>
          <p class="text-xs text-slate">
            Leave blank for an irregular or transferee class.
          </p>
        </div>
      </div>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div class="space-y-1 sm:col-span-2">
          <Label :for="fieldId('instructor')">Instructor</Label>
          <input
            :id="fieldId('instructor')"
            v-model="form.instructorName"
            type="text"
            maxlength="120"
            placeholder="Instructor name"
            class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20"
            :disabled="saving"
            :aria-invalid="!!errors.instructorName"
            :aria-describedby="errors.instructorName ? errorId('instructor') : undefined"
          >
          <p v-if="errors.instructorName" :id="errorId('instructor')" class="text-xs text-danger">
            {{ errors.instructorName }}
          </p>
        </div>
        <div class="space-y-1">
          <Label :for="fieldId('capacity')">Capacity</Label>
          <input
            :id="fieldId('capacity')"
            v-model="form.capacity"
            type="number"
            min="0"
            max="1000"
            inputmode="numeric"
            placeholder="Unlimited"
            class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20"
            :disabled="saving"
            :aria-invalid="!!errors.capacity"
            :aria-describedby="errors.capacity ? errorId('capacity') : undefined"
          >
          <p v-if="errors.capacity" :id="errorId('capacity')" class="text-xs text-danger">
            {{ errors.capacity }}
          </p>
          <p v-else class="text-xs text-slate">
            Empty means unlimited.
          </p>
        </div>
      </div>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div class="space-y-1">
          <Label :for="fieldId('status')">Status</Label>
          <select
            :id="fieldId('status')"
            v-model="form.status"
            :class="fieldClass"
            :disabled="saving"
            :aria-invalid="!!errors.status"
            :aria-describedby="errors.status ? errorId('status') : undefined"
          >
            <option value="open">
              Open
            </option>
            <option value="closed">
              Closed
            </option>
            <option value="cancelled">
              Cancelled
            </option>
          </select>
          <p v-if="errors.status" :id="errorId('status')" class="text-xs text-danger">
            {{ errors.status }}
          </p>
        </div>
        <div class="space-y-1 sm:col-span-2">
          <Label :for="fieldId('notes')">Notes</Label>
          <textarea
            :id="fieldId('notes')"
            v-model="form.notes"
            maxlength="500"
            rows="2"
            placeholder="Optional note for the enrollment team"
            :class="textareaClass"
            :disabled="saving"
          />
        </div>
      </div>

      <MeetingEditor v-model="meetings" :other-meetings="otherMeetings" :disabled="saving" />

      <div class="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
        <Button
          type="button"
          variant="outline"
          :disabled="saving"
          @click="close"
        >
          Cancel
        </Button>
        <Button type="submit" variant="gold" :disabled="saving || !semester">
          {{ saving ? 'Saving…' : offering ? 'Save changes' : 'Create offering' }}
        </Button>
      </div>
    </form>
  </dialog>
</template>
