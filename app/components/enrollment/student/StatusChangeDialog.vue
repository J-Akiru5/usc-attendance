<script setup lang="ts">
import { nextTick, onMounted, ref, useId, watch } from 'vue'
import Button from '@/components/ui/Button.vue'
import Label from '@/components/ui/Label.vue'
import { STUDENT_STATUSES, studentStatusLabel } from './utils'

const props = defineProps<{
  open: boolean
  studentName: string
  currentStatus: string
  currentGraduationYear: string
  busy: boolean
  error: string
}>()

const emit = defineEmits<{
  close: []
  submit: [payload: { status: string, reason: string, graduationYear: string | null }]
}>()

const uid = useId()
const dialog = ref<HTMLDialogElement | null>(null)
const status = ref('active')
const reason = ref('')
const graduationYear = ref('')
const fieldErrors = ref<Record<string, string>>({})
const titleId = `${uid}-title`
const descriptionId = `${uid}-description`
const statusId = `${uid}-status`
const reasonId = `${uid}-reason`
const yearId = `${uid}-year`
const statusErrorId = `${uid}-status-error`
const reasonErrorId = `${uid}-reason-error`
const yearErrorId = `${uid}-year-error`

async function show() {
  await nextTick()
  if (dialog.value && !dialog.value.open) dialog.value.showModal()
  document.getElementById(statusId)?.focus()
}

watch(() => props.open, (open) => {
  if (open) {
    status.value = props.currentStatus
    reason.value = ''
    graduationYear.value = props.currentGraduationYear
    fieldErrors.value = {}
    void show()
  } else if (dialog.value?.open) {
    dialog.value.close()
  }
})

onMounted(() => {
  if (props.open) {
    status.value = props.currentStatus
    graduationYear.value = props.currentGraduationYear
    void show()
  }
})

function close() {
  if (props.busy) return
  emit('close')
}

function submit() {
  const next: Record<string, string> = {}
  if (!status.value) next.status = 'Choose the new status.'
  else if (status.value === props.currentStatus) next.status = 'Choose a status different from the current one.'
  if (reason.value.trim().length < 3) next.reason = 'Record a short reason of at least 3 characters.'
  if (status.value === 'graduated' && graduationYear.value && !/^\d{4}$/.test(graduationYear.value)) {
    next.graduationYear = 'Use a four-digit graduation year, or leave it empty.'
  }
  fieldErrors.value = next
  if (Object.keys(next).length > 0) {
    void nextTick(() => {
      if (next.status) document.getElementById(statusId)?.focus()
      else if (next.graduationYear) document.getElementById(yearId)?.focus()
      else document.getElementById(reasonId)?.focus()
    })
    return
  }
  emit('submit', {
    status: status.value,
    reason: reason.value.trim(),
    graduationYear: status.value === 'graduated' ? graduationYear.value.trim() || null : null
  })
}
</script>

<template>
  <dialog
    ref="dialog"
    class="w-full max-w-md rounded-2xl border border-line bg-white p-0 text-ink shadow-xl backdrop:bg-black/50"
    :aria-labelledby="titleId"
    :aria-describedby="descriptionId"
    :aria-busy="busy"
    @cancel.prevent="close"
    @click.self="close"
  >
    <form class="space-y-4 p-5" novalidate @submit.prevent="submit">
      <div>
        <h2 :id="titleId" class="text-lg font-bold font-serif text-navy">
          Change student status
        </h2>
        <p :id="descriptionId" class="mt-1 text-sm text-slate">
          {{ studentName }} is currently {{ studentStatusLabel(currentStatus).toLowerCase() }}. The change and reason are
          recorded in the audit log.
        </p>
      </div>

      <div v-if="error" class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
        {{ error }}
      </div>

      <div class="space-y-1">
        <Label :for="statusId">New status</Label>
        <select
          :id="statusId"
          v-model="status"
          class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
          :disabled="busy"
          :aria-invalid="!!fieldErrors.status"
          :aria-describedby="fieldErrors.status ? statusErrorId : undefined"
          autofocus
        >
          <option v-for="option in STUDENT_STATUSES" :key="option" :value="option">
            {{ studentStatusLabel(option) }}
          </option>
        </select>
        <p v-if="fieldErrors.status" :id="statusErrorId" class="text-xs text-danger">
          {{ fieldErrors.status }}
        </p>
      </div>

      <div v-if="status === 'graduated'" class="space-y-1">
        <Label :for="yearId">Graduation year</Label>
        <input
          :id="yearId"
          v-model="graduationYear"
          type="text"
          inputmode="numeric"
          maxlength="4"
          placeholder="2026"
          class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20"
          :disabled="busy"
          :aria-invalid="!!fieldErrors.graduationYear"
          :aria-describedby="fieldErrors.graduationYear ? yearErrorId : undefined"
        >
        <p v-if="fieldErrors.graduationYear" :id="yearErrorId" class="text-xs text-danger">
          {{ fieldErrors.graduationYear }}
        </p>
        <p v-else class="text-xs text-slate">
          Optional. Graduated students appear in the Alumni tab and leave live event audiences.
        </p>
      </div>

      <div class="space-y-1">
        <Label :for="reasonId">Reason</Label>
        <textarea
          :id="reasonId"
          v-model="reason"
          rows="3"
          maxlength="300"
          placeholder="Why is this status changing?"
          class="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20"
          :disabled="busy"
          :aria-invalid="!!fieldErrors.reason"
          :aria-describedby="fieldErrors.reason ? reasonErrorId : undefined"
        />
        <p v-if="fieldErrors.reason" :id="reasonErrorId" class="text-xs text-danger">
          {{ fieldErrors.reason }}
        </p>
      </div>

      <div class="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          :disabled="busy"
          @click="close"
        >
          Cancel
        </Button>
        <Button type="submit" variant="gold" :disabled="busy">
          {{ busy ? 'Saving…' : 'Change status' }}
        </Button>
      </div>
    </form>
  </dialog>
</template>
