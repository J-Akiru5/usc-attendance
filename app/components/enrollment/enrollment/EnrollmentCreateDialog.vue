<script setup lang="ts">
import { computed, nextTick, onMounted, ref, useId, watch } from 'vue'
import { api } from '@/lib/api'
import Button from '@/components/ui/Button.vue'
import Label from '@/components/ui/Label.vue'
import EnrollmentStudentPicker from './EnrollmentStudentPicker.vue'
import type { EnrollmentStudent } from './utils'
import { createdEnrollmentId } from './utils'
import type { AcademicCollege } from '../offering/utils'
import { semesterLabel } from '../offering/utils'
import { apiErrorMessage } from '../offering/api'

const props = defineProps<{
  open: boolean
  semesters: Array<{ id: string, name: string, academicYear?: string | null, term?: string | null, status?: string, isCurrent?: boolean, maxUnits?: number }>
  colleges: AcademicCollege[]
  defaultSemesterId: string
}>()

const emit = defineEmits<{
  close: []
  created: [id: string]
}>()

const uid = useId()
const dialog = ref<HTMLDialogElement | null>(null)
const studentId = ref('')
const selectedStudent = ref<EnrollmentStudent | null>(null)
const semesterId = ref('')
const sectionId = ref('')
const autoFill = ref(true)
const overrideWindow = ref(false)
const overrideReason = ref('')
const saving = ref(false)
const error = ref('')
const fieldErrors = ref<Record<string, string>>({})
const titleId = `${uid}-title`
const descriptionId = `${uid}-description`
const semesterFieldId = `${uid}-semester`
const sectionFieldId = `${uid}-section`
const autoFillId = `${uid}-auto-fill`
const overrideId = `${uid}-override`
const overrideReasonId = `${uid}-override-reason`

const studentProfile = computed(() => selectedStudent.value?.studentProfile ?? null)

const sectionOptions = computed(() => {
  const profile = studentProfile.value
  if (!profile?.programRef) return []
  const college = props.colleges.find(item =>
    item.programs.some(program => program.id === profile.programRef?.id)
  )
  const program = college?.programs.find(item => item.id === profile.programRef?.id)
  if (!college || !program) return []
  return program.sections
    .filter(section => !profile.yearLevel || section.yearLevel === profile.yearLevel)
    .map(section => ({
      id: section.id,
      name: section.name,
      yearLevel: section.yearLevel,
      programId: program.id,
      collegeId: college.id
    }))
})

function reset() {
  studentId.value = ''
  selectedStudent.value = null
  semesterId.value = props.defaultSemesterId
  sectionId.value = ''
  autoFill.value = true
  overrideWindow.value = false
  overrideReason.value = ''
  error.value = ''
  fieldErrors.value = {}
}

async function show() {
  await nextTick()
  if (dialog.value && !dialog.value.open) dialog.value.showModal()
  dialog.value?.querySelector<HTMLInputElement>('input[type="search"]')?.focus()
}

watch(() => props.open, (open) => {
  if (open) {
    reset()
    void show()
  } else if (dialog.value?.open) {
    dialog.value.close()
  }
})

onMounted(() => {
  if (props.open) {
    reset()
    void show()
  }
})

watch(overrideWindow, (value) => {
  if (value) autoFill.value = false
})

function onStudentSelected(student: EnrollmentStudent | null) {
  selectedStudent.value = student
  studentId.value = student?.id ?? ''
  sectionId.value = ''
  autoFill.value = !student || (student.studentProfile?.studentType ?? 'regular') === 'regular'
  if (student && !semesterId.value) semesterId.value = props.defaultSemesterId
  clearField('studentId')
}

function clearField(key: string) {
  if (!fieldErrors.value[key]) return
  fieldErrors.value = Object.fromEntries(
    Object.entries(fieldErrors.value).filter(([name]) => name !== key)
  )
}

function validate(): boolean {
  const next: Record<string, string> = {}
  if (!studentId.value) next.studentId = 'Choose the student to enroll.'
  if (!semesterId.value) next.semesterId = 'Choose the semester.'
  if (sectionId.value && !sectionOptions.value.some(section => section.id === sectionId.value)) {
    next.sectionId = 'Choose the block section again.'
  } else if (autoFill.value && !sectionId.value) {
    next.sectionId = 'Choose a block section to auto-fill its curriculum, or turn auto-fill off.'
  }
  if (overrideWindow.value && overrideReason.value.trim().length < 3) {
    next.overrideReason = 'Record a short reason for enrolling outside the window.'
  }
  fieldErrors.value = next
  if (Object.keys(next).length > 0) {
    const first = Object.keys(next)[0]
    void nextTick(() => {
      if (first === 'studentId') dialog.value?.querySelector<HTMLInputElement>('input[type="search"]')?.focus()
      else if (first === 'semesterId') document.getElementById(semesterFieldId)?.focus()
      else if (first === 'sectionId') document.getElementById(sectionFieldId)?.focus()
      else document.getElementById(overrideReasonId)?.focus()
    })
    return false
  }
  return true
}

async function submit() {
  if (!validate()) return
  saving.value = true
  error.value = ''
  try {
    const profile = studentProfile.value
    const chosenSection = sectionOptions.value.find(section => section.id === sectionId.value)
    const collegeId = profile?.college?.id ?? chosenSection?.collegeId ?? null
    const programId = profile?.programRef?.id ?? chosenSection?.programId ?? null
    const yearLevel = profile?.yearLevel ?? chosenSection?.yearLevel ?? null
    const hasFullPlacement = !!(collegeId && programId && yearLevel)
    const response = await api.post<unknown>('/enrollment/enrollments', {
      userId: studentId.value,
      semesterId: semesterId.value,
      sectionId: sectionId.value || null,
      ...(hasFullPlacement ? { programId, collegeId, yearLevel } : {}),
      isIrregular: !sectionId.value,
      autoFill: autoFill.value,
      overrideReason: overrideWindow.value ? overrideReason.value.trim() : null
    })
    emit('created', createdEnrollmentId(response))
  } catch (err: unknown) {
    error.value = apiErrorMessage(err, 'create the enrollment')
  } finally {
    saving.value = false
  }
}

function close() {
  if (saving.value) return
  emit('close')
}
</script>

<template>
  <dialog
    ref="dialog"
    class="w-full max-w-lg rounded-2xl border border-line bg-white p-0 text-ink shadow-xl backdrop:bg-black/50"
    :aria-labelledby="titleId"
    :aria-describedby="descriptionId"
    :aria-busy="saving"
    @cancel.prevent="close"
    @click.self="close"
  >
    <form class="space-y-4 p-5" novalidate @submit.prevent="submit">
      <div class="flex items-start justify-between gap-3">
        <div>
          <h2 :id="titleId" class="text-xl font-bold font-serif text-navy">
            New term enrollment
          </h2>
          <p :id="descriptionId" class="text-sm text-slate">
            Create one term record for a student. Course lines come next.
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

      <div v-if="error" class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
        <p>{{ error }}</p>
        <p v-if="autoFill" class="mt-1 text-xs">
          If the block curriculum could not be added, try again with auto-fill off and add the courses from the
          enrollment detail page.
        </p>
      </div>

      <div v-if="Object.keys(fieldErrors).length > 0" class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
        <p class="font-semibold">
          Check these fields before continuing:
        </p>
        <ul class="mt-1 list-disc space-y-1 pl-5">
          <li v-for="(message, key) in fieldErrors" :key="key">
            {{ message }}
          </li>
        </ul>
      </div>

      <div class="space-y-1">
        <EnrollmentStudentPicker
          v-model="studentId"
          :selected="selectedStudent"
          :disabled="saving"
          @select="onStudentSelected"
        />
        <p v-if="fieldErrors.studentId" class="text-xs text-danger">
          {{ fieldErrors.studentId }}
        </p>
      </div>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div class="space-y-1">
          <Label :for="semesterFieldId">Semester</Label>
          <select
            :id="semesterFieldId"
            v-model="semesterId"
            class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
            :disabled="saving"
            :aria-invalid="!!fieldErrors.semesterId"
            :aria-describedby="fieldErrors.semesterId ? `${uid}-semester-error` : undefined"
            @change="clearField('semesterId')"
          >
            <option value="">
              Choose a semester
            </option>
            <option v-for="semester in semesters" :key="semester.id" :value="semester.id">
              {{ semesterLabel(semester) }}{{ semester.isCurrent ? ' (current)' : '' }}
            </option>
          </select>
          <p v-if="fieldErrors.semesterId" :id="`${uid}-semester-error`" class="text-xs text-danger">
            {{ fieldErrors.semesterId }}
          </p>
        </div>

        <div class="space-y-1">
          <Label :for="sectionFieldId">Block section</Label>
          <select
            :id="sectionFieldId"
            v-model="sectionId"
            class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
            :disabled="saving || !selectedStudent"
            :aria-invalid="!!fieldErrors.sectionId"
            :aria-describedby="fieldErrors.sectionId ? `${uid}-section-error` : undefined"
            @change="clearField('sectionId')"
          >
            <option value="">
              {{ selectedStudent && sectionOptions.length === 0 ? 'No block section' : 'No block section / irregular' }}
            </option>
            <option v-for="section in sectionOptions" :key="section.id" :value="section.id">
              {{ section.name }} (Year {{ section.yearLevel }})
            </option>
          </select>
          <p v-if="fieldErrors.sectionId" :id="`${uid}-section-error`" class="text-xs text-danger">
            {{ fieldErrors.sectionId }}
          </p>
          <p v-else class="text-xs text-slate">
            Transferees and irregular students may enroll without a block.
          </p>
        </div>
      </div>

      <div class="rounded-lg border border-line bg-paper px-3 py-2 text-sm">
        <p v-if="selectedStudent" class="text-navy">
          <span class="font-medium">{{ selectedStudent.name }}</span>
          <span class="block text-xs text-slate">
            {{ studentProfile?.studentNo ?? 'No student number' }} ·
            {{ studentProfile?.programRef?.code ?? 'No program' }} ·
            {{ studentProfile?.yearLevel ? `Year ${studentProfile.yearLevel}` : 'Year —' }}
          </span>
        </p>
        <p v-else class="text-xs text-slate">
          Search and choose a student first. Placement comes from the canonical student record.
        </p>
      </div>

      <div class="flex items-start gap-2">
        <input
          :id="autoFillId"
          v-model="autoFill"
          type="checkbox"
          class="mt-1"
          :disabled="saving || overrideWindow"
        >
        <label :for="autoFillId" class="text-sm text-navy">
          Add the block curriculum courses automatically
          <span class="block text-xs font-normal text-slate">
            Uses the selected section's program, year and term. You can add or drop lines afterwards.
            <span v-if="overrideWindow"> Turn off the window override to auto-fill.</span>
          </span>
        </label>
      </div>

      <div class="flex items-start gap-2">
        <input
          :id="overrideId"
          v-model="overrideWindow"
          type="checkbox"
          class="mt-1"
          :disabled="saving"
        >
        <label :for="overrideId" class="text-sm text-navy">
          Enroll outside the configured window
          <span class="block text-xs font-normal text-slate">
            A manager override. Record the reason below; it is stored on the enrollment and in the audit log.
          </span>
        </label>
      </div>

      <div v-if="overrideWindow" class="space-y-1">
        <Label :for="overrideReasonId">Override reason</Label>
        <textarea
          :id="overrideReasonId"
          v-model="overrideReason"
          rows="2"
          maxlength="300"
          placeholder="Why is this enrollment outside the window?"
          class="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20"
          :disabled="saving"
          :aria-invalid="!!fieldErrors.overrideReason"
          :aria-describedby="fieldErrors.overrideReason ? `${uid}-override-error` : undefined"
        />
        <p v-if="fieldErrors.overrideReason" :id="`${uid}-override-error`" class="text-xs text-danger">
          {{ fieldErrors.overrideReason }}
        </p>
      </div>

      <div class="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
        <Button
          type="button"
          variant="outline"
          :disabled="saving"
          @click="close"
        >
          Cancel
        </Button>
        <Button type="submit" variant="gold" :disabled="saving">
          {{ saving ? 'Creating…' : 'Create enrollment' }}
        </Button>
      </div>
    </form>
  </dialog>
</template>
