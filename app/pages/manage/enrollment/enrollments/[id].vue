<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { api } from '@/lib/api'
import { useAuthStore } from '@/stores/auth'
import Badge from '@/components/ui/Badge.vue'
import Button from '@/components/ui/Button.vue'
import Card from '@/components/ui/Card.vue'
import CardContent from '@/components/ui/CardContent.vue'
import CardHeader from '@/components/ui/CardHeader.vue'
import CardTitle from '@/components/ui/CardTitle.vue'
import EnrollmentLineEditor from '@/components/enrollment/enrollment/EnrollmentLineEditor.vue'
import ReasonDialog from '@/components/enrollment/enrollment/ReasonDialog.vue'
import type { EnrollmentDetail, EnrollmentLine } from '@/components/enrollment/enrollment/utils'
import {
  enrollmentIssues,
  enrollmentStatusLabel,
  enrollmentStatusVariant,
  enrollmentStudentOf,
  enrollmentStudentProfile,
  enrollmentTermLabel,
  formatDate,
  formatDateTime,
  lineStatusLabel,
  lineStatusVariant,
  studentNoOf,
  studentStatusOf,
  studentTypeOf,
  unwrapEnrollment
} from '@/components/enrollment/enrollment/utils'
import { formatMeetings } from '@/components/enrollment/offering/utils'
import { apiErrorMessage, asRecord } from '@/components/enrollment/offering/api'
import { isEnrollmentManager } from '@/components/enrollment/shell/enrollment-ui'

definePageMeta({ layout: 'dashboard', requiresAuth: true, roles: ['super_admin', 'staff', 'client'] })

const route = useRoute()
const auth = useAuthStore()
const canManage = computed(() => isEnrollmentManager(auth.user))
const enrollmentId = computed(() => String(route.params.id ?? ''))

const enrollment = ref<EnrollmentDetail | null>(null)
const loading = ref(true)
const error = ref('')
const notice = ref('')
const actionError = ref('')
const actionBusy = ref(false)

const dropLineTarget = ref<EnrollmentLine | null>(null)
const dropLineOpen = ref(false)
const dropLineBusy = ref(false)
const dropLineError = ref('')

const dropTermOpen = ref(false)
const dropTermBusy = ref(false)
const dropTermError = ref('')

const student = computed(() => enrollment.value ? enrollmentStudentOf(enrollment.value) : null)
const profile = computed(() => enrollment.value ? enrollmentStudentProfile(enrollment.value) : null)
const semester = computed(() => enrollment.value?.semester ?? null)
const placement = computed(() => {
  if (!enrollment.value) {
    return { college: '—', program: '—', year: '—', section: '—' }
  }
  const summary = enrollment.value
  return {
    college: summary.college?.code ?? profile.value?.college?.code ?? '—',
    program: summary.program?.code ?? profile.value?.programRef?.code ?? '—',
    year: (summary.yearLevel ?? profile.value?.yearLevel) ? `Year ${summary.yearLevel ?? profile.value?.yearLevel}` : '—',
    section: summary.section?.name ?? profile.value?.section?.name ?? 'No block section'
  }
})
const lines = computed(() => {
  const rows = enrollment.value?.lines ?? []
  return [...rows].sort((a, b) => (a.offering?.course?.code ?? '').localeCompare(b.offering?.course?.code ?? ''))
})
const enrolledLines = computed(() => lines.value.filter(line => line.status === 'enrolled'))
const waitlistedLines = computed(() => lines.value.filter(line => line.status === 'waitlisted'))
const studentStatus = computed(() => enrollment.value ? studentStatusOf(enrollment.value) : 'active')
const studentType = computed(() => enrollment.value ? studentTypeOf(enrollment.value) : 'regular')
const isOpen = computed(() => enrollment.value?.status === 'draft' || enrollment.value?.status === 'enrolled')
const isDraft = computed(() => enrollment.value?.status === 'draft')
const canChangeLines = computed(() => canManage.value && isOpen.value)
const draftLineCount = computed(() => lines.value.filter(line => line.status === 'enrolled' || line.status === 'waitlisted').length)
const maxUnits = computed(() => semester.value?.maxUnits ?? null)
const issues = computed(() => {
  if (!enrollment.value) return []
  const list = enrollmentIssues(enrollment.value)
  if (enrollment.value.status === 'draft' && draftLineCount.value === 0) {
    list.unshift({
      key: 'draft-empty',
      severity: 'warning' as const,
      message: 'This draft has no course lines yet. Add at least one course before finalizing it.'
    })
  }
  return list
})

async function load() {
  loading.value = !enrollment.value
  error.value = ''
  try {
    const payload = await api.get<unknown>(`/enrollment/enrollments/${enrollmentId.value}`)
    const detail = unwrapEnrollment(payload)
    if (!detail) throw new Error('The enrollment record was empty.')
    enrollment.value = detail
  } catch (err: unknown) {
    error.value = apiErrorMessage(err, 'load the enrollment')
  } finally {
    loading.value = false
  }
}

onMounted(load)

watch(enrollmentId, () => {
  enrollment.value = null
  notice.value = ''
  actionError.value = ''
  dropLineOpen.value = false
  dropLineTarget.value = null
  dropTermOpen.value = false
  void load()
})

async function reload() {
  await load()
}

function setActionError(err: unknown, action: string) {
  actionError.value = apiErrorMessage(err, action)
}

function openDropLine(line: EnrollmentLine) {
  dropLineTarget.value = line
  dropLineError.value = ''
  dropLineOpen.value = true
}

async function confirmDropLine(reason: string, override: boolean) {
  const line = dropLineTarget.value
  if (!line) return
  dropLineBusy.value = true
  dropLineError.value = ''
  try {
    const response = await api.patch<unknown>(`/enrollment/enrollments/${enrollmentId.value}/lines/${line.id}`, {
      status: 'dropped',
      reason,
      override
    })
    const promoted = asRecord(asRecord(response).promoted)
    const promotedId = typeof promoted.id === 'string' ? promoted.id : ''
    dropLineOpen.value = false
    dropLineTarget.value = null
    notice.value = promotedId
      ? 'Course dropped. The first waitlisted student was promoted into the seat.'
      : 'Course dropped.'
    actionError.value = ''
    await reload()
  } catch (err: unknown) {
    dropLineError.value = apiErrorMessage(err, 'drop the course')
  } finally {
    dropLineBusy.value = false
  }
}

async function finalizeEnrollment() {
  if (!window.confirm('Finalize this term enrollment? The student will be marked enrolled for the semester.')) return
  actionBusy.value = true
  actionError.value = ''
  notice.value = ''
  try {
    await api.patch(`/enrollment/enrollments/${enrollmentId.value}`, { status: 'enrolled' })
    notice.value = 'Term enrollment finalized. The student is now enrolled.'
    await reload()
  } catch (err: unknown) {
    setActionError(err, 'finalize the enrollment')
  } finally {
    actionBusy.value = false
  }
}

async function completeTerm() {
  if (!window.confirm('Mark this term enrollment as completed? Prerequisites become usable for later terms.')) return
  actionBusy.value = true
  actionError.value = ''
  notice.value = ''
  try {
    await api.post(`/enrollment/enrollments/${enrollmentId.value}/complete`, {})
    notice.value = 'Term enrollment marked completed.'
    await reload()
  } catch (err: unknown) {
    setActionError(err, 'complete the enrollment')
  } finally {
    actionBusy.value = false
  }
}

function openDropTerm() {
  dropTermError.value = ''
  dropTermOpen.value = true
}

async function confirmDropTerm(reason: string, override: boolean) {
  dropTermBusy.value = true
  dropTermError.value = ''
  try {
    if (isDraft.value) {
      await api.delete(`/enrollment/enrollments/${enrollmentId.value}`, { reason, override })
      notice.value = 'Draft enrollment cancelled. The lines remain in the audit history.'
    } else {
      await api.post(`/enrollment/enrollments/${enrollmentId.value}/drop`, { reason, override })
      notice.value = 'Term enrollment dropped. The lines remain for the audit history.'
    }
    dropTermOpen.value = false
    actionError.value = ''
    await reload()
  } catch (err: unknown) {
    dropTermError.value = apiErrorMessage(err, isDraft.value ? 'cancel the draft' : 'drop the term')
  } finally {
    dropTermBusy.value = false
  }
}

function onLineAdded(message: string) {
  notice.value = message
  actionError.value = ''
  void reload()
}

function printEnrollment() {
  window.print()
}

function lineLabel(line: EnrollmentLine): string {
  return `${line.offering?.course?.code ?? 'Course'} — ${line.offering?.course?.title ?? 'Untitled'}`
}

function dropLineDescription(line: EnrollmentLine | null): string {
  if (!line) return ''
  if (line.status === 'enrolled') {
    return `${lineLabel(line)} will be marked dropped. A waitlisted student may be promoted into the seat.`
  }
  return `${lineLabel(line)} will be removed from the waitlist.`
}
</script>

<template>
  <div class="mx-auto max-w-5xl space-y-4">
    <div>
      <NuxtLink to="/manage/enrollment/enrollments" class="text-xs font-semibold text-navy hover:underline">
        ← All enrollments
      </NuxtLink>
    </div>

    <div v-if="loading" class="rounded-xl border border-line bg-white px-4 py-12 text-center text-slate" role="status">
      Loading the enrollment…
    </div>

    <div v-else-if="error" class="space-y-3">
      <div class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
        {{ error }}
      </div>
      <Button variant="outline" @click="load">
        Try again
      </Button>
    </div>

    <template v-else-if="enrollment">
      <div class="rounded-2xl bg-gradient-to-br from-navy-deep via-navy to-navy-light p-5 text-white">
        <div class="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div class="text-xs font-bold uppercase tracking-widest text-gold-soft">
              Term enrollment
            </div>
            <h1 class="mt-1 text-2xl font-bold font-serif">
              {{ student?.name ?? 'Student' }}
            </h1>
            <div class="mt-2 flex flex-wrap items-center gap-3 text-xs text-white/70">
              <span class="font-mono">{{ studentNoOf(enrollment) || 'No student number' }}</span>
              <span>{{ placement.program }} · {{ placement.year }} · {{ placement.section }}</span>
              <span>{{ semester ? enrollmentTermLabel(semester) : 'Semester' }}</span>
              <span v-if="studentType !== 'regular'" class="font-semibold text-gold-soft">{{ studentType }}</span>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <Badge :variant="enrollmentStatusVariant(enrollment.status)" class="bg-white/15 text-white">
              {{ enrollmentStatusLabel(enrollment.status) }}
            </Badge>
            <NuxtLink
              v-if="student"
              :to="`/manage/enrollment/students/${student.id}`"
              class="rounded-lg border border-white/30 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/10"
            >
              Student 360
            </NuxtLink>
          </div>
        </div>
        <div class="mt-4 flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            class="border-white/30 text-white hover:bg-white/10"
            @click="printEnrollment"
          >
            Print
          </Button>
          <Button
            v-if="canManage && enrollment.status === 'enrolled'"
            variant="gold"
            size="sm"
            :disabled="actionBusy"
            @click="completeTerm"
          >
            {{ actionBusy ? 'Saving…' : 'Mark completed' }}
          </Button>
          <Button
            v-if="canManage && isDraft"
            variant="gold"
            size="sm"
            :disabled="actionBusy || draftLineCount === 0"
            :title="draftLineCount === 0 ? 'Add at least one course before finalizing' : undefined"
            @click="finalizeEnrollment"
          >
            {{ actionBusy ? 'Saving…' : 'Finalize enrollment' }}
          </Button>
          <Button
            v-if="canManage && isOpen"
            variant="outline"
            size="sm"
            class="border-white/30 text-white hover:bg-white/10"
            :disabled="actionBusy"
            @click="openDropTerm"
          >
            {{ isDraft ? 'Cancel draft…' : 'Drop term…' }}
          </Button>
        </div>
      </div>

      <div v-if="actionError" class="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger" role="alert">
        {{ actionError }}
      </div>
      <div v-if="notice" class="rounded-lg border border-success/40 bg-success/10 px-4 py-3 text-sm text-success" role="status">
        {{ notice }}
      </div>

      <div class="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card>
          <CardContent class="p-4">
            <div class="text-xs uppercase tracking-wide text-slate">
              Total units
            </div>
            <div class="mt-1 text-2xl font-bold font-serif text-navy">
              {{ enrollment.totalUnits }}
            </div>
            <div class="text-xs text-slate">
              {{ maxUnits ? `of ${maxUnits} allowed` : 'No term limit set' }}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent class="p-4">
            <div class="text-xs uppercase tracking-wide text-slate">
              Courses
            </div>
            <div class="mt-1 text-2xl font-bold font-serif text-navy">
              {{ lines.length }}
            </div>
            <div class="text-xs text-slate">
              {{ enrolledLines.length }} enrolled
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent class="p-4">
            <div class="text-xs uppercase tracking-wide text-slate">
              Waitlisted
            </div>
            <div class="mt-1 text-2xl font-bold font-serif text-navy">
              {{ waitlistedLines.length }}
            </div>
            <div class="text-xs text-slate">
              {{ waitlistedLines.length === 1 ? 'student in a queue' : 'students in queues' }}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent class="p-4">
            <div class="text-xs uppercase tracking-wide text-slate">
              Student status
            </div>
            <div class="mt-1 text-lg font-semibold capitalize text-navy">
              {{ studentStatus }}
            </div>
            <div class="text-xs text-slate">
              {{ studentType }}
            </div>
          </CardContent>
        </Card>
      </div>

      <div v-if="enrollment.overrideReason" class="rounded-lg border border-gold/40 bg-gold/10 px-4 py-3 text-sm text-gold-dark">
        <span class="font-semibold">Override recorded:</span> {{ enrollment.overrideReason }}
      </div>

      <Card>
        <CardHeader class="pb-3">
          <CardTitle class="text-base">
            Checks
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p v-if="issues.length === 0" class="text-sm text-success">
            No visible issues: the term load, course list and schedule look consistent.
          </p>
          <ul v-else class="space-y-2">
            <li v-for="issue in issues" :key="issue.key" class="flex items-start gap-2 text-sm">
              <Badge :variant="issue.severity === 'error' ? 'danger' : 'warning'" class="mt-0.5">
                {{ issue.severity === 'error' ? 'Error' : 'Warning' }}
              </Badge>
              <span class="text-slate">{{ issue.message }}</span>
            </li>
          </ul>
          <p class="mt-2 text-xs text-slate">
            The server re-checks every rule when a line is added or changed. A manager can override a conflict by
            recording a reason.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader class="flex flex-wrap items-center justify-between gap-2 pb-3">
          <CardTitle class="text-base">
            Courses
          </CardTitle>
          <span class="text-xs text-slate">
            {{ enrollment.totalUnits }} unit{{ enrollment.totalUnits === 1 ? '' : 's' }} total
          </span>
        </CardHeader>
        <CardContent class="space-y-4">
          <div v-if="lines.length === 0" class="rounded-lg border border-dashed border-line bg-paper px-4 py-6 text-center text-sm text-slate">
            No course lines yet. Add the first course below.
          </div>

          <div
            v-else
            class="overflow-x-auto rounded-xl border border-line"
            tabindex="0"
            role="region"
            aria-label="Enrollment course lines"
          >
            <table class="w-full text-sm">
              <caption class="sr-only">
                Courses in this term enrollment
              </caption>
              <thead class="bg-paper">
                <tr>
                  <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                    Course
                  </th>
                  <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                    Schedule
                  </th>
                  <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                    Section / instructor
                  </th>
                  <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                    Units
                  </th>
                  <th scope="col" class="px-3 py-2 text-left text-[10px] font-bold uppercase tracking-wider text-slate">
                    Status
                  </th>
                  <th scope="col" class="px-3 py-2 text-right text-[10px] font-bold uppercase tracking-wider text-slate">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="line in lines" :key="line.id" class="border-t border-line align-top">
                  <td class="px-3 py-2">
                    <div class="font-medium text-navy">
                      {{ line.offering?.course?.code ?? 'Course' }}
                    </div>
                    <div class="text-xs text-slate">
                      {{ line.offering?.course?.title ?? 'Untitled' }}
                    </div>
                    <div v-if="line.overrideReason" class="mt-1 text-xs font-medium text-gold-dark">
                      Override: {{ line.overrideReason }}
                    </div>
                  </td>
                  <td class="px-3 py-2 text-slate">
                    {{ formatMeetings(line.offering?.meetings) }}
                  </td>
                  <td class="px-3 py-2 text-slate">
                    {{ line.offering?.section?.name ?? 'No block section' }}
                    <div class="text-xs">
                      {{ line.offering?.instructorName ?? 'No instructor' }}
                    </div>
                  </td>
                  <td class="px-3 py-2 text-slate">
                    {{ line.units }}
                  </td>
                  <td class="px-3 py-2">
                    <Badge :variant="lineStatusVariant(line.status)">
                      {{ lineStatusLabel(line.status) }}
                    </Badge>
                    <div v-if="line.status === 'dropped' && line.dropReason" class="mt-1 max-w-48 text-xs text-slate">
                      {{ line.dropReason }}
                      <span v-if="line.droppedAt">· {{ formatDate(line.droppedAt) }}</span>
                    </div>
                  </td>
                  <td class="px-3 py-2">
                    <div class="flex flex-wrap justify-end gap-2">
                      <Button
                        v-if="canChangeLines && (line.status === 'enrolled' || line.status === 'waitlisted')"
                        variant="outline"
                        size="sm"
                        :disabled="actionBusy"
                        :aria-label="`Drop ${line.offering?.course?.code ?? 'course'}`"
                        @click="openDropLine(line)"
                      >
                        Drop
                      </Button>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <EnrollmentLineEditor
            v-if="canManage"
            :enrollment-id="enrollment.id"
            :semester-id="enrollment.semester?.id ?? ''"
            :existing-lines="lines"
            :disabled="!isOpen"
            :can-override="canManage"
            @added="onLineAdded"
          />
          <p v-else class="text-xs text-slate">
            Staff accounts can view this record but cannot add or drop courses.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader class="pb-3">
          <CardTitle class="text-base">
            Record
          </CardTitle>
        </CardHeader>
        <CardContent class="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
          <div>
            <div class="text-xs uppercase tracking-wide text-slate">
              Created
            </div>
            <div class="text-navy">
              {{ formatDateTime(enrollment.createdAt) }}
            </div>
          </div>
          <div>
            <div class="text-xs uppercase tracking-wide text-slate">
              Last updated
            </div>
            <div class="text-navy">
              {{ formatDateTime(enrollment.updatedAt) }}
            </div>
          </div>
          <div>
            <div class="text-xs uppercase tracking-wide text-slate">
              Enrolled at
            </div>
            <div class="text-navy">
              {{ formatDateTime(enrollment.enrolledAt) }}
            </div>
          </div>
          <div>
            <div class="text-xs uppercase tracking-wide text-slate">
              Dropped at
            </div>
            <div class="text-navy">
              {{ formatDateTime(enrollment.droppedAt) }}
            </div>
            <p v-if="enrollment.dropReason" class="text-xs text-slate">
              {{ enrollment.dropReason }}
            </p>
          </div>
          <div>
            <div class="text-xs uppercase tracking-wide text-slate">
              Placement
            </div>
            <div class="text-navy">
              {{ placement.college }} · {{ placement.program }} · {{ placement.year }} · {{ placement.section }}
            </div>
          </div>
          <div>
            <div class="text-xs uppercase tracking-wide text-slate">
              Irregular
            </div>
            <div class="text-navy">
              {{ enrollment.isIrregular ? 'Yes — no block requirement' : 'No' }}
            </div>
          </div>
        </CardContent>
      </Card>

      <ReasonDialog
        :open="dropLineOpen"
        title="Drop this course"
        :description="dropLineDescription(dropLineTarget)"
        label="Drop reason"
        confirm-label="Drop course"
        :busy="dropLineBusy"
        :error="dropLineError"
        allow-override
        @close="dropLineOpen = false"
        @confirm="confirmDropLine"
      />

      <ReasonDialog
        :open="dropTermOpen"
        :title="isDraft ? 'Cancel this draft enrollment' : 'Drop this term enrollment'"
        :description="isDraft
          ? 'The draft and its lines remain in the audit history as cancelled. A reason is required.'
          : 'The term record and its course lines stay for the audit history. A reason is required.'"
        label="Reason"
        :confirm-label="isDraft ? 'Cancel draft' : 'Drop term'"
        :busy="dropTermBusy"
        :error="dropTermError"
        allow-override
        @close="dropTermOpen = false"
        @confirm="confirmDropTerm"
      />
    </template>
  </div>
</template>
