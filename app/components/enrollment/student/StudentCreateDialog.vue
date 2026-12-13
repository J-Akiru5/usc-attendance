<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import Button from '@/components/ui/Button.vue'
import Label from '@/components/ui/Label.vue'
import type { AcademicCollege } from '../offering/utils'
import {
  STUDENT_STATUSES,
  STUDENT_TYPES,
  studentStatusLabel,
  studentTypeLabel,
  type StudentCreatePayload
} from './utils'

const props = defineProps<{
  open: boolean
  colleges: AcademicCollege[]
  busy: boolean
  error: string
}>()

const emit = defineEmits<{
  close: []
  submit: [payload: StudentCreatePayload]
}>()

const uid = useId()
const dialog = ref<HTMLDialogElement | null>(null)
const studentNo = ref('')
const name = ref('')
const email = ref('')
const collegeCode = ref('')
const programCode = ref('')
const yearLevel = ref('')
const sectionName = ref('')
const status = ref('active')
const studentType = ref('regular')
const contactNumber = ref('')
const fieldErrors = ref<Record<string, string>>({})
const titleId = `${uid}-title`
const descriptionId = `${uid}-description`
const fieldClass = 'h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20 disabled:opacity-60'

const focusableSelector = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ')

let previousFocus: HTMLElement | null = null

function idOf(field: string): string {
  return `${uid}-${field}`
}

function errorIdOf(field: string): string {
  return `${uid}-${field}-error`
}

const selectedCollege = computed(() =>
  props.colleges.find(college => college.code === collegeCode.value) ?? null
)

const programOptions = computed(() => selectedCollege.value
  ? selectedCollege.value.programs
  : props.colleges.flatMap(college => college.programs)
)

const selectedProgram = computed(() =>
  programOptions.value.find(program => program.code === programCode.value) ?? null
)

const yearOptions = computed(() => {
  const max = selectedProgram.value?.yearLevels ?? 6
  return Array.from({ length: max }, (_, index) => index + 1)
})

const sectionOptions = computed(() => {
  const programs = selectedProgram.value ? [selectedProgram.value] : programOptions.value
  const year = Number(yearLevel.value)
  return programs.flatMap(program => program.sections
    .filter(section => !year || section.yearLevel === year)
    .map(section => ({
      id: section.id,
      name: section.name,
      yearLevel: section.yearLevel,
      programCode: program.code
    })))
})

function reset() {
  studentNo.value = ''
  name.value = ''
  email.value = ''
  collegeCode.value = ''
  programCode.value = ''
  yearLevel.value = ''
  sectionName.value = ''
  status.value = 'active'
  studentType.value = 'regular'
  contactNumber.value = ''
  fieldErrors.value = {}
}

async function show() {
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  await nextTick()
  if (dialog.value && !dialog.value.open) dialog.value.showModal()
  await nextTick()
  document.getElementById(idOf('studentNo'))?.focus()
}

function restoreFocus() {
  const target = previousFocus
  previousFocus = null
  if (target?.isConnected) target.focus()
}

watch(() => props.open, (open) => {
  if (open) {
    reset()
    void show()
  } else if (dialog.value?.open) {
    dialog.value.close()
    restoreFocus()
  }
})

onMounted(() => {
  if (props.open) {
    reset()
    void show()
  }
})

onBeforeUnmount(() => {
  if (dialog.value?.open) dialog.value.close()
  restoreFocus()
})
watch(collegeCode, (value) => {
  if (!value) {
    programCode.value = ''
  } else if (programCode.value && !programOptions.value.some(program => program.code === programCode.value)) {
    programCode.value = ''
  }
  if (yearLevel.value && !yearOptions.value.includes(Number(yearLevel.value))) {
    yearLevel.value = ''
  }
})

watch(programCode, () => {
  const program = selectedProgram.value
  if (program && !collegeCode.value) {
    const owner = props.colleges.find(college => college.programs.some(item => item.id === program.id))
    if (owner) collegeCode.value = owner.code
  }
  if (yearLevel.value && !yearOptions.value.includes(Number(yearLevel.value))) {
    yearLevel.value = ''
  }
  if (sectionName.value && !sectionOptions.value.some(section => section.name === sectionName.value)) {
    sectionName.value = ''
  }
})

watch(yearLevel, () => {
  if (sectionName.value && !sectionOptions.value.some(section => section.name === sectionName.value)) {
    sectionName.value = ''
  }
})

function clearField(field: string) {
  if (!fieldErrors.value[field]) return
  fieldErrors.value = Object.fromEntries(
    Object.entries(fieldErrors.value).filter(([key]) => key !== field)
  )
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Tab') return
  const root = dialog.value
  if (!root) return

  const elements = Array.from(root.querySelectorAll<HTMLElement>(focusableSelector))
    .filter(element => element.getClientRects().length > 0)
  if (elements.length === 0) {
    event.preventDefault()
    root.focus()
    return
  }

  const first = elements[0]!
  const last = elements[elements.length - 1]!
  if (document.activeElement === root || !root.contains(document.activeElement)) {
    event.preventDefault()
    ;(event.shiftKey ? last : first).focus()
    return
  }

  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

function close() {
  if (props.busy) return
  emit('close')
}

function buildErrors(): Record<string, string> {
  const next: Record<string, string> = {}
  const no = studentNo.value.trim().toUpperCase()
  if (!no) {
    next.studentNo = 'Enter the student number.'
  } else if (!/^[A-Z0-9][A-Z0-9-]{3,19}$/.test(no)) {
    next.studentNo = 'Use 4–20 letters, numbers or dashes (for example 2024-0001).'
  }

  const fullName = name.value.replace(/\s+/g, ' ').trim()
  if (!fullName) {
    next.name = 'Enter the full name.'
  } else if (fullName.length < 2 || fullName.length > 100 || !/^[\p{L}][\p{L}\s.,'’-]*$/u.test(fullName)) {
    next.name = 'Use letters, spaces and . , \' - only.'
  }

  const address = email.value.trim().toLowerCase()
  if (!address) {
    next.email = 'Enter the email address.'
  } else if (address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
    next.email = 'Enter a valid email address.'
  }

  if (collegeCode.value && !props.colleges.some(college => college.code === collegeCode.value)) {
    next.collegeCode = 'Choose the college again.'
  }
  if (programCode.value && !programOptions.value.some(program => program.code === programCode.value)) {
    next.programCode = 'Choose the program again.'
  }
  if (yearLevel.value && !yearOptions.value.includes(Number(yearLevel.value))) {
    next.yearLevel = `Choose a year from 1 to ${yearOptions.value.length}.`
  }
  if (sectionName.value && !sectionOptions.value.some(section => section.name === sectionName.value)) {
    next.sectionName = 'Choose the section again.'
  }

  const contact = contactNumber.value.trim()
  if (contact && !/^[0-9+()\s-]{7,20}$/.test(contact)) {
    next.contactNumber = 'Use 7–20 digits, spaces, dashes, parentheses or +.'
  }

  return next
}

function submit() {
  const next = buildErrors()
  fieldErrors.value = next
  const first = Object.keys(next)[0]
  if (first) {
    void nextTick(() => document.getElementById(idOf(first))?.focus())
    return
  }

  emit('submit', {
    studentNo: studentNo.value.trim().toUpperCase(),
    name: name.value.replace(/\s+/g, ' ').trim(),
    email: email.value.trim().toLowerCase(),
    collegeCode: collegeCode.value || null,
    programCode: programCode.value || null,
    yearLevel: yearLevel.value ? Number(yearLevel.value) : null,
    sectionName: sectionName.value || null,
    status: status.value,
    studentType: studentType.value,
    contactNumber: contactNumber.value.trim() || null
  })
}
</script>

<template>
  <dialog
    ref="dialog"
    class="max-h-[calc(100vh-2rem)] w-full max-w-2xl overflow-y-auto rounded-2xl border border-line bg-white p-0 text-ink shadow-xl backdrop:bg-black/50"
    tabindex="-1"
    :aria-labelledby="titleId"
    :aria-describedby="descriptionId"
    :aria-busy="busy"
    @cancel.prevent="close"
    @click.self="close"
    @keydown="onKeydown"
    @close="restoreFocus"
  >
    <form class="space-y-4 p-5" novalidate @submit.prevent="submit">
      <div class="flex items-start justify-between gap-3">
        <div>
          <h2 :id="titleId" class="text-xl font-bold font-serif text-navy">
            New student
          </h2>
          <p :id="descriptionId" class="mt-1 text-sm text-slate">
            Add one student to the canonical list used by enrollment, events, attendance, fines and clearance.
            Provisioned students can claim their account later.
          </p>
        </div>
        <button
          type="button"
          class="rounded-lg p-2 text-slate hover:bg-paper hover:text-navy"
          :disabled="busy"
          aria-label="Close dialog"
          @click="close"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>

      <div v-if="error" class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
        {{ error }}
      </div>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div class="space-y-1">
          <Label :for="idOf('studentNo')">
            Student no.
            <span class="text-danger" aria-hidden="true">*</span>
            <span class="sr-only">(required)</span>
          </Label>
          <input
            :id="idOf('studentNo')"
            v-model="studentNo"
            type="text"
            maxlength="20"
            placeholder="2024-0001"
            autocomplete="off"
            :class="fieldClass"
            :disabled="busy"
            :aria-invalid="!!fieldErrors.studentNo"
            :aria-describedby="fieldErrors.studentNo ? errorIdOf('studentNo') : undefined"
            @input="clearField('studentNo')"
          >
          <p v-if="fieldErrors.studentNo" :id="errorIdOf('studentNo')" class="text-xs text-danger">
            {{ fieldErrors.studentNo }}
          </p>
          <p v-else class="text-xs text-slate">
            Unique across the campus.
          </p>
        </div>

        <div class="space-y-1">
          <Label :for="idOf('name')">
            Full name
            <span class="text-danger" aria-hidden="true">*</span>
            <span class="sr-only">(required)</span>
          </Label>
          <input
            :id="idOf('name')"
            v-model="name"
            type="text"
            maxlength="100"
            placeholder="Juan Dela Cruz"
            autocomplete="off"
            :class="fieldClass"
            :disabled="busy"
            :aria-invalid="!!fieldErrors.name"
            :aria-describedby="fieldErrors.name ? errorIdOf('name') : undefined"
            @input="clearField('name')"
          >
          <p v-if="fieldErrors.name" :id="errorIdOf('name')" class="text-xs text-danger">
            {{ fieldErrors.name }}
          </p>
        </div>

        <div class="space-y-1 sm:col-span-2">
          <Label :for="idOf('email')">
            Email
            <span class="text-danger" aria-hidden="true">*</span>
            <span class="sr-only">(required)</span>
          </Label>
          <input
            :id="idOf('email')"
            v-model="email"
            type="email"
            maxlength="254"
            placeholder="juan@isufst.edu.ph"
            autocomplete="off"
            :class="fieldClass"
            :disabled="busy"
            :aria-invalid="!!fieldErrors.email"
            :aria-describedby="fieldErrors.email ? errorIdOf('email') : undefined"
            @input="clearField('email')"
          >
          <p v-if="fieldErrors.email" :id="errorIdOf('email')" class="text-xs text-danger">
            {{ fieldErrors.email }}
          </p>
          <p v-else class="text-xs text-slate">
            The email identifies the account the student claims later.
          </p>
        </div>

        <div class="space-y-1">
          <Label :for="idOf('collegeCode')">College</Label>
          <select
            :id="idOf('collegeCode')"
            v-model="collegeCode"
            :class="fieldClass"
            :disabled="busy"
            :aria-invalid="!!fieldErrors.collegeCode"
            :aria-describedby="fieldErrors.collegeCode ? errorIdOf('collegeCode') : undefined"
            @change="clearField('collegeCode')"
          >
            <option value="">
              No college (optional)
            </option>
            <option v-for="college in colleges" :key="college.id" :value="college.code">
              {{ college.code }} — {{ college.name }}
            </option>
          </select>
          <p v-if="fieldErrors.collegeCode" :id="errorIdOf('collegeCode')" class="text-xs text-danger">
            {{ fieldErrors.collegeCode }}
          </p>
        </div>

        <div class="space-y-1">
          <Label :for="idOf('programCode')">Program</Label>
          <select
            :id="idOf('programCode')"
            v-model="programCode"
            :class="fieldClass"
            :disabled="busy"
            :aria-invalid="!!fieldErrors.programCode"
            :aria-describedby="fieldErrors.programCode ? errorIdOf('programCode') : undefined"
            @change="clearField('programCode')"
          >
            <option value="">
              No program (optional)
            </option>
            <option v-for="program in programOptions" :key="program.id" :value="program.code">
              {{ program.code }} — {{ program.name }}
            </option>
          </select>
          <p v-if="fieldErrors.programCode" :id="errorIdOf('programCode')" class="text-xs text-danger">
            {{ fieldErrors.programCode }}
          </p>
        </div>

        <div class="space-y-1">
          <Label :for="idOf('yearLevel')">Year level</Label>
          <select
            :id="idOf('yearLevel')"
            v-model="yearLevel"
            :class="fieldClass"
            :disabled="busy"
            :aria-invalid="!!fieldErrors.yearLevel"
            :aria-describedby="fieldErrors.yearLevel ? errorIdOf('yearLevel') : undefined"
            @change="clearField('yearLevel')"
          >
            <option value="">
              Not set (optional)
            </option>
            <option v-for="year in yearOptions" :key="year" :value="String(year)">
              Year {{ year }}
            </option>
          </select>
          <p v-if="fieldErrors.yearLevel" :id="errorIdOf('yearLevel')" class="text-xs text-danger">
            {{ fieldErrors.yearLevel }}
          </p>
        </div>

        <div class="space-y-1">
          <Label :for="idOf('sectionName')">Section</Label>
          <select
            :id="idOf('sectionName')"
            v-model="sectionName"
            :class="fieldClass"
            :disabled="busy"
            :aria-invalid="!!fieldErrors.sectionName"
            :aria-describedby="fieldErrors.sectionName ? errorIdOf('sectionName') : undefined"
            @change="clearField('sectionName')"
          >
            <option value="">
              No section (optional)
            </option>
            <option v-for="section in sectionOptions" :key="section.id" :value="section.name">
              {{ section.programCode }} {{ section.name }} (Year {{ section.yearLevel }})
            </option>
          </select>
          <p v-if="fieldErrors.sectionName" :id="errorIdOf('sectionName')" class="text-xs text-danger">
            {{ fieldErrors.sectionName }}
          </p>
        </div>

        <div class="space-y-1">
          <Label :for="idOf('status')">Status</Label>
          <select
            :id="idOf('status')"
            v-model="status"
            :class="fieldClass"
            :disabled="busy"
            :aria-invalid="!!fieldErrors.status"
            :aria-describedby="fieldErrors.status ? errorIdOf('status') : undefined"
            @change="clearField('status')"
          >
            <option v-for="option in STUDENT_STATUSES" :key="option" :value="option">
              {{ studentStatusLabel(option) }}
            </option>
          </select>
          <p v-if="fieldErrors.status" :id="errorIdOf('status')" class="text-xs text-danger">
            {{ fieldErrors.status }}
          </p>
        </div>

        <div class="space-y-1">
          <Label :for="idOf('studentType')">Student type</Label>
          <select
            :id="idOf('studentType')"
            v-model="studentType"
            :class="fieldClass"
            :disabled="busy"
            :aria-invalid="!!fieldErrors.studentType"
            :aria-describedby="fieldErrors.studentType ? errorIdOf('studentType') : undefined"
            @change="clearField('studentType')"
          >
            <option v-for="option in STUDENT_TYPES" :key="option" :value="option">
              {{ studentTypeLabel(option) }}
            </option>
          </select>
          <p v-if="fieldErrors.studentType" :id="errorIdOf('studentType')" class="text-xs text-danger">
            {{ fieldErrors.studentType }}
          </p>
        </div>

        <div class="space-y-1 sm:col-span-2">
          <Label :for="idOf('contactNumber')">Contact number</Label>
          <input
            :id="idOf('contactNumber')"
            v-model="contactNumber"
            type="tel"
            maxlength="20"
            placeholder="+63 912 345 6789"
            autocomplete="off"
            :class="fieldClass"
            :disabled="busy"
            :aria-invalid="!!fieldErrors.contactNumber"
            :aria-describedby="fieldErrors.contactNumber ? errorIdOf('contactNumber') : undefined"
            @input="clearField('contactNumber')"
          >
          <p v-if="fieldErrors.contactNumber" :id="errorIdOf('contactNumber')" class="text-xs text-danger">
            {{ fieldErrors.contactNumber }}
          </p>
          <p v-else class="text-xs text-slate">
            Optional. Not written to the audit log.
          </p>
        </div>
      </div>

      <div class="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
        <Button
          type="button"
          variant="outline"
          :disabled="busy"
          @click="close"
        >
          Cancel
        </Button>
        <Button type="submit" variant="gold" :disabled="busy">
          {{ busy ? 'Adding…' : 'Add student' }}
        </Button>
      </div>
    </form>
  </dialog>
</template>
