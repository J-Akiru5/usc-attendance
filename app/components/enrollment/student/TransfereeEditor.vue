<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { api } from '@/lib/api'
import Badge from '@/components/ui/Badge.vue'
import Button from '@/components/ui/Button.vue'
import Card from '@/components/ui/Card.vue'
import CardContent from '@/components/ui/CardContent.vue'
import CardHeader from '@/components/ui/CardHeader.vue'
import CardTitle from '@/components/ui/CardTitle.vue'
import Label from '@/components/ui/Label.vue'
import type { TransfereeRecord } from './utils'
import { formatDate } from './utils'
import type { CourseOption } from '../offering/utils'
import { apiErrorMessage } from '../offering/api'

const props = withDefaults(defineProps<{
  studentId: string
  record: TransfereeRecord | null
  canManage: boolean
  courses?: CourseOption[]
}>(), {
  courses: () => []
})

const emit = defineEmits<{
  saved: []
}>()

const uid = useId()
const previousSchool = ref('')
const previousProgram = ref('')
const transferDate = ref('')
const notes = ref('')
const reasonError = ref('')
const savingRecord = ref(false)
const recordError = ref('')
const recordNotice = ref('')

const credit = ref({
  courseId: '',
  courseCode: '',
  courseTitle: '',
  units: '3',
  grade: '',
  creditedTerm: '',
  status: 'credited'
})
const creditError = ref('')
const creditFieldError = ref('')
const savingCredit = ref(false)
const removingCreditId = ref('')

const credits = computed(() => props.record?.credits ?? [])

const recordFieldId = `${uid}-previous-school`
const programFieldId = `${uid}-previous-program`
const dateFieldId = `${uid}-transfer-date`
const notesFieldId = `${uid}-notes`
const creditCodeId = `${uid}-credit-code`
const creditTitleId = `${uid}-credit-title`
const creditUnitsId = `${uid}-credit-units`

function syncFromRecord() {
  previousSchool.value = props.record?.previousSchool ?? ''
  previousProgram.value = props.record?.previousProgram ?? ''
  transferDate.value = props.record?.transferDate ? props.record.transferDate.slice(0, 10) : ''
  notes.value = props.record?.notes ?? ''
}

watch(() => props.record, syncFromRecord, { immediate: true, deep: true })

async function saveRecord() {
  recordError.value = ''
  recordNotice.value = ''
  reasonError.value = ''
  if (previousSchool.value.trim().length < 2) {
    reasonError.value = 'Record the previous school (at least 2 characters).'
    return
  }
  savingRecord.value = true
  try {
    await api.post(`/enrollment/students/${props.studentId}/transferee`, {
      previousSchool: previousSchool.value.trim(),
      previousProgram: previousProgram.value.trim() || null,
      transferDate: transferDate.value || null,
      notes: notes.value.trim() || null
    })
    recordNotice.value = 'Transferee record saved.'
    emit('saved')
  } catch (err: unknown) {
    recordError.value = apiErrorMessage(err, 'save the transferee record')
  } finally {
    savingRecord.value = false
  }
}

function onCoursePick() {
  const course = props.courses.find(item => item.id === credit.value.courseId)
  if (!course) return
  credit.value.courseCode = course.code
  credit.value.courseTitle = course.title
  credit.value.units = String(course.units)
}

function validateCredit(): boolean {
  const units = Number(credit.value.units)
  if (!credit.value.courseCode.trim()) {
    creditFieldError.value = 'Enter the previous course code.'
    return false
  }
  if (credit.value.courseTitle.trim().length < 3) {
    creditFieldError.value = 'Enter the previous course title (at least 3 characters).'
    return false
  }
  if (!Number.isInteger(units) || units < 1 || units > 24) {
    creditFieldError.value = 'Units must be a whole number between 1 and 24.'
    return false
  }
  creditFieldError.value = ''
  return true
}

async function addCredit() {
  if (!validateCredit()) return
  savingCredit.value = true
  creditError.value = ''
  try {
    await api.post(`/enrollment/students/${props.studentId}/transferee/credits`, {
      courseId: credit.value.courseId || null,
      courseCode: credit.value.courseCode.trim(),
      courseTitle: credit.value.courseTitle.trim(),
      units: Number(credit.value.units),
      grade: credit.value.grade.trim() || null,
      creditedTerm: credit.value.creditedTerm.trim() || null,
      status: credit.value.status
    })
    credit.value = {
      courseId: '',
      courseCode: '',
      courseTitle: '',
      units: '3',
      grade: '',
      creditedTerm: '',
      status: 'credited'
    }
    emit('saved')
  } catch (err: unknown) {
    creditError.value = apiErrorMessage(err, 'add the credited course')
  } finally {
    savingCredit.value = false
  }
}

async function removeCredit(id: string) {
  if (!window.confirm('Remove this credited course? Prerequisite checks will stop counting it.')) return
  removingCreditId.value = id
  creditError.value = ''
  try {
    await api.delete(`/enrollment/students/${props.studentId}/transferee/credits/${id}`)
    emit('saved')
  } catch (err: unknown) {
    creditError.value = apiErrorMessage(err, 'remove the credited course')
  } finally {
    removingCreditId.value = ''
  }
}

function creditStatusVariant(status: string | undefined): 'default' | 'success' | 'warning' {
  if (status === 'credited') return 'success'
  if (status === 'pending') return 'warning'
  return 'default'
}
</script>

<template>
  <Card>
    <CardHeader class="pb-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <CardTitle class="text-base">
          Transferee record
        </CardTitle>
        <Badge v-if="record" variant="default">
          {{ credits.length }} credited course{{ credits.length === 1 ? '' : 's' }}
        </Badge>
      </div>
    </CardHeader>
    <CardContent class="space-y-4">
      <div v-if="recordError" class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
        {{ recordError }}
      </div>
      <div v-if="recordNotice" class="rounded-lg border border-success/40 bg-success/10 px-4 py-3 text-sm text-success" role="status">
        {{ recordNotice }}
      </div>

      <div v-if="!record && !canManage" class="text-sm text-slate">
        No transferee record. A manager can add one when the student transfers credit from another school.
      </div>

      <div v-else-if="canManage" class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div class="space-y-1">
          <Label :for="recordFieldId">Previous school</Label>
          <input
            :id="recordFieldId"
            v-model="previousSchool"
            type="text"
            maxlength="120"
            placeholder="Previous school"
            class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20"
            :disabled="savingRecord"
            :aria-invalid="!!reasonError"
          >
        </div>
        <div class="space-y-1">
          <Label :for="programFieldId">Previous program</Label>
          <input
            :id="programFieldId"
            v-model="previousProgram"
            type="text"
            maxlength="80"
            placeholder="Optional"
            class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20"
            :disabled="savingRecord"
          >
        </div>
        <div class="space-y-1">
          <Label :for="dateFieldId">Transfer date</Label>
          <input
            :id="dateFieldId"
            v-model="transferDate"
            type="date"
            class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
            :disabled="savingRecord"
          >
        </div>
        <div class="space-y-1">
          <Label :for="notesFieldId">Notes</Label>
          <input
            :id="notesFieldId"
            v-model="notes"
            type="text"
            maxlength="500"
            placeholder="Optional"
            class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20"
            :disabled="savingRecord"
          >
        </div>
        <p v-if="reasonError" class="text-xs text-danger">
          {{ reasonError }}
        </p>
        <div class="sm:col-span-2">
          <Button
            variant="outline"
            size="sm"
            :disabled="savingRecord"
            @click="saveRecord"
          >
            {{ savingRecord ? 'Saving…' : record ? 'Save record' : 'Create transferee record' }}
          </Button>
        </div>
      </div>

      <div v-else-if="record" class="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
        <div>
          <div class="text-xs uppercase tracking-wide text-slate">
            Previous school
          </div>
          <div class="text-navy">
            {{ record.previousSchool }}
          </div>
        </div>
        <div>
          <div class="text-xs uppercase tracking-wide text-slate">
            Previous program
          </div>
          <div class="text-navy">
            {{ record.previousProgram ?? '—' }}
          </div>
        </div>
        <div>
          <div class="text-xs uppercase tracking-wide text-slate">
            Transfer date
          </div>
          <div class="text-navy">
            {{ formatDate(record.transferDate) }}
          </div>
        </div>
        <p v-if="record.notes" class="text-xs text-slate sm:col-span-3">
          {{ record.notes }}
        </p>
      </div>

      <div class="space-y-2">
        <h4 class="text-sm font-semibold text-navy">
          Credited courses
        </h4>
        <p v-if="!record" class="text-xs text-slate">
          Save the transferee record first, then add the courses to credit.
        </p>
        <div v-else-if="credits.length === 0" class="rounded-lg border border-dashed border-line bg-paper px-4 py-3 text-sm text-slate">
          No credited courses yet. Add the previous school's courses so prerequisites can count them.
        </div>
        <div
          v-else
          class="overflow-x-auto rounded-xl border border-line"
          tabindex="0"
          role="region"
          aria-label="Credited courses"
        >
          <table class="w-full text-sm">
            <caption class="sr-only">
              Courses credited from the previous school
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
                  Grade
                </th>
                <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                  Term
                </th>
                <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                  Status
                </th>
                <th v-if="canManage" scope="col" class="px-3 py-2 text-right text-[10px] font-bold uppercase tracking-wider text-slate">
                  <span class="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in credits" :key="row.id" class="border-t border-line">
                <td class="px-3 py-2 font-mono text-xs text-navy">
                  {{ row.courseCode }}
                </td>
                <td class="px-3 py-2 text-slate">
                  {{ row.courseTitle }}
                </td>
                <td class="px-3 py-2 text-slate">
                  {{ row.units }}
                </td>
                <td class="px-3 py-2 text-slate">
                  {{ row.grade ?? '—' }}
                </td>
                <td class="px-3 py-2 text-slate">
                  {{ row.creditedTerm ?? '—' }}
                </td>
                <td class="px-3 py-2">
                  <Badge :variant="creditStatusVariant(row.status)">
                    {{ row.status ?? 'credited' }}
                  </Badge>
                </td>
                <td v-if="canManage" class="px-3 py-2">
                  <div class="flex justify-end">
                    <Button
                      variant="ghost"
                      size="sm"
                      :disabled="removingCreditId === row.id"
                      :aria-label="`Remove ${row.courseCode} credit`"
                      @click="removeCredit(row.id)"
                    >
                      {{ removingCreditId === row.id ? 'Removing…' : 'Remove' }}
                    </Button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-if="canManage && record" class="rounded-lg border border-line bg-paper p-3 space-y-3">
          <p class="text-sm font-semibold text-navy">
            Add a credited course
          </p>
          <div v-if="creditError" class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
            {{ creditError }}
          </div>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div v-if="courses.length > 0" class="space-y-1 sm:col-span-2 lg:col-span-3">
              <Label :for="`${uid}-credit-course`">Link to a catalog course</Label>
              <select
                :id="`${uid}-credit-course`"
                v-model="credit.courseId"
                class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
                :disabled="savingCredit"
                @change="onCoursePick"
              >
                <option value="">
                  Not linked — use the previous school's course details
                </option>
                <option v-for="course in courses" :key="course.id" :value="course.id">
                  {{ course.code }} — {{ course.title }} ({{ course.units }} units)
                </option>
              </select>
              <p class="text-xs text-slate">
                Linking a catalog course lets its prerequisites count this credit.
              </p>
            </div>
            <div class="space-y-1">
              <Label :for="creditCodeId">Course code</Label>
              <input
                :id="creditCodeId"
                v-model="credit.courseCode"
                type="text"
                maxlength="16"
                placeholder="IT 101"
                class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20"
                :disabled="savingCredit"
              >
            </div>
            <div class="space-y-1 sm:col-span-2">
              <Label :for="creditTitleId">Course title</Label>
              <input
                :id="creditTitleId"
                v-model="credit.courseTitle"
                type="text"
                maxlength="120"
                placeholder="Introduction to Computing"
                class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20"
                :disabled="savingCredit"
              >
            </div>
            <div class="space-y-1">
              <Label :for="creditUnitsId">Units</Label>
              <input
                :id="creditUnitsId"
                v-model="credit.units"
                type="number"
                min="1"
                max="24"
                inputmode="numeric"
                class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
                :disabled="savingCredit"
              >
            </div>
            <div class="space-y-1">
              <Label :for="`${uid}-credit-grade`">Grade</Label>
              <input
                :id="`${uid}-credit-grade`"
                v-model="credit.grade"
                type="text"
                maxlength="8"
                placeholder="Optional"
                class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20"
                :disabled="savingCredit"
              >
            </div>
            <div class="space-y-1">
              <Label :for="`${uid}-credit-term`">Credited term</Label>
              <input
                :id="`${uid}-credit-term`"
                v-model="credit.creditedTerm"
                type="text"
                maxlength="20"
                placeholder="Optional"
                class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink placeholder:text-slate focus:outline-none focus:ring-2 focus:ring-navy/20"
                :disabled="savingCredit"
              >
            </div>
            <div class="space-y-1">
              <Label :for="`${uid}-credit-status`">Status</Label>
              <select
                :id="`${uid}-credit-status`"
                v-model="credit.status"
                class="h-10 w-full rounded-lg border border-line bg-white px-3 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-navy/20"
                :disabled="savingCredit"
              >
                <option value="credited">
                  Credited
                </option>
                <option value="pending">
                  Pending
                </option>
                <option value="rejected">
                  Rejected
                </option>
              </select>
            </div>
          </div>
          <p v-if="creditFieldError" class="text-xs text-danger">
            {{ creditFieldError }}
          </p>
          <Button
            variant="gold"
            size="sm"
            :disabled="savingCredit"
            @click="addCredit"
          >
            {{ savingCredit ? 'Adding…' : 'Add credited course' }}
          </Button>
        </div>
      </div>
    </CardContent>
  </Card>
</template>
